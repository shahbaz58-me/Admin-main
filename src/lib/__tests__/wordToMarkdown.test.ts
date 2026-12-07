import { describe, expect, it } from 'vitest';
import {
  convertClipboardHtmlToMarkdown,
  hasStructuredRichHtml,
  insertConvertedPasteAtSelection,
  isMicrosoftWordHtml,
  markdownToSafeEditorHtml,
  plainTextToSafeEditorHtml,
  serializeEditorHtmlToMarkdown,
} from '../wordToMarkdown';
import { parseInlineMarkdown, parseSafeMarkdownBlocks } from '../blogCms';

describe('Microsoft Word clipboard detection', () => {
  it('detects authentic Windows/macOS Microsoft Word HTML fingerprints', () => {
    const wordHtml = `
      <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">
      <head><meta name="ProgId" content="Word.Document"></head>
      <body><!--StartFragment--><p class="MsoNormal">Hello World</p><!--EndFragment--></body>
      </html>
    `;
    expect(isMicrosoftWordHtml(wordHtml)).toBe(true);
    expect(hasStructuredRichHtml(wordHtml)).toBe(true);
    expect(isMicrosoftWordHtml('<p>Plain paragraph</p>')).toBe(false);
    expect(hasStructuredRichHtml('<p>Plain paragraph</p>')).toBe(false);
  });
});

describe('Microsoft Word HTML to Markdown conversion', () => {
  it('preserves Title, Subtitle, Headings H1-H6, bold, italic, underline, strikethrough, highlights, and blockquotes', () => {
    const wordHtml = `
      <html xmlns:w="urn:schemas-microsoft-com:office:word">
      <body>
      <!--StartFragment-->
      <p class="MsoTitle">Complete Prepress Preparation Guide</p>
      <p class="MsoSubtitle">Step-by-step print-ready checklist for packaging &amp; apparel</p>
      <h1>Main Section One</h1>
      <p class="MsoHeading2">Typography &amp; Fonts</p>
      <h3>Bleed &amp; Margin Setup</h3>
      <p class="MsoHeading4">Dieline Overprint</p>
      <h5>Layer Naming</h5>
      <h6>Revision Note</h6>
      <p class="MsoNormal">
        Always use <strong>300 DPI raster assets </strong>and <span style="font-style:italic">vector outlines</span>,
        apply <u>spot white underbase</u> where needed, highlight <span style="mso-highlight:yellow">safety margins</span>,
        and avoid <span style="text-decoration:line-through">low-res RGB screenshots</span>.
        Combine <span style="font-weight:700;font-style:italic">critical trim marks</span> cleanly.
      </p>
      <p class="MsoQuote">Always inspect separations before exporting PDF/X-1a.</p>
      <p class="MsoNormal"><o:p>&nbsp;</o:p></p>
      <p class="MsoNormal">Second paragraph after empty Office spacer.</p>
      <!--EndFragment-->
      </body>
      </html>
    `;

    const result = convertClipboardHtmlToMarkdown(wordHtml);
    expect(result.isWordHtml).toBe(true);
    expect(result.stats.headings).toBe(8);

    const md = result.markdown;
    expect(md).toContain('# Complete Prepress Preparation Guide');
    expect(md).toContain('## Step-by-step print-ready checklist for packaging & apparel');
    expect(md).toContain('# Main Section One');
    expect(md).toContain('## Typography & Fonts');
    expect(md).toContain('### Bleed & Margin Setup');
    expect(md).toContain('#### Dieline Overprint');
    expect(md).toContain('##### Layer Naming');
    expect(md).toContain('###### Revision Note');
    // Leading/trailing whitespace hoisted cleanly outside markers:
    expect(md).toContain('**300 DPI raster assets** and *vector outlines*');
    expect(md).toContain('<u>spot white underbase</u>');
    expect(md).toContain('==safety margins==');
    expect(md).toContain('~~low-res RGB screenshots~~');
    expect(md).toContain('***critical trim marks***');
    expect(md).toContain('> Always inspect separations before exporting PDF/X-1a.');
    expect(md).toContain('\n\nSecond paragraph after empty Office spacer.');
    // No duplicate excessive blank lines
    expect(md).not.toContain('\n\n\n');
  });

  it('never merges paragraphs across inline wrappers, unclosed p tags, double breaks, or desktop Word conditional markers', () => {
    const trickyHtml = `
      <html xmlns:w="urn:schemas-microsoft-com:office:word">
      <body>
      <!--StartFragment-->
      <b style="font-weight:normal">
        <p class="MsoNormal">First verify all packaging files.</p>
        <p class="MsoNormal">Over the last two years, prepress standards evolved.</p>
      </b>
      <span><p>Your proofs are ready to go.<p>Then the brand owner signs off.</span>
      <p>Line A<br><br>Line B after double break<br>Line C soft break</p>
      <p class="MsoListParagraphCxSpFirst" style="mso-list:l0 level1 lfo1">
        <![if !supportLists]><span>·&nbsp;&nbsp;</span><![endif]>Desktop Word bullet one
      </p>
      <p class="MsoListParagraphCxSpLast" style="mso-list:l0 level1 lfo1">
        <![if !supportLists]><span>·&nbsp;&nbsp;</span><![endif]>Desktop Word bullet two
      </p>
      <!--EndFragment-->
      </body>
      </html>
    `;

    const result = convertClipboardHtmlToMarkdown(trickyHtml);
    const md = result.markdown;

    expect(md).not.toContain('files.Over');
    expect(md).not.toContain('go.Then');
    expect(md).not.toContain('·');
    expect(md).toContain('First verify all packaging files.\n\nOver the last two years');
    expect(md).toContain('Your proofs are ready to go.\n\nThen the brand owner signs off.');
    expect(md).toContain('Line A\n\nLine B after double break  \nLine C soft break');
    expect(md).toContain('- Desktop Word bullet one\n- Desktop Word bullet two');
  });

  it('preserves bullet lists, numbered lists, and nested Word MsoListParagraph lists', () => {
    const wordListHtml = `
      <html xmlns:w="urn:schemas-microsoft-com:office:word">
      <head>
        <style>
          @list l0:level1 { mso-level-number-format: bullet; }
          @list l0:level2 { mso-level-number-format: bullet; }
          @list l1:level1 { mso-level-number-format: decimal; }
          @list l1:level2 { mso-level-number-format: lower-alpha; }
        </style>
      </head>
      <body>
      <!--StartFragment-->
      <p class="MsoListParagraphCxSpFirst" style="mso-list:l0 level1 lfo1">
        <!--[if !supportLists]--><span>·&nbsp;&nbsp;&nbsp;&nbsp; </span><!--[endif]-->Prepare <b>vector artwork</b>
      </p>
      <p class="MsoListParagraphCxSpMiddle" style="mso-list:l0 level2 lfo1">
        <!--[if !supportLists]--><span>o&nbsp;&nbsp;&nbsp;&nbsp; </span><!--[endif]-->Convert fonts to outlines
      </p>
      <p class="MsoListParagraphCxSpLast" style="mso-list:l0 level1 lfo1">
        <!--[if !supportLists]--><span>·&nbsp;&nbsp;&nbsp;&nbsp; </span><!--[endif]-->Check 3mm bleed
      </p>
      <p class="MsoListParagraphCxSpFirst" style="mso-list:l1 level1 lfo2">
        <!--[if !supportLists]--><span>1.&nbsp;&nbsp; </span><!--[endif]-->Upload design files
      </p>
      <p class="MsoListParagraphCxSpMiddle" style="mso-list:l1 level2 lfo2">
        <!--[if !supportLists]--><span>a.&nbsp;&nbsp; </span><!--[endif]-->Verify CMYK swatches
      </p>
      <p class="MsoListParagraphCxSpLast" style="mso-list:l1 level1 lfo2">
        <!--[if !supportLists]--><span>2.&nbsp;&nbsp; </span><!--[endif]-->Approve digital proof
      </p>
      <!--EndFragment-->
      </body>
      </html>
    `;

    const result = convertClipboardHtmlToMarkdown(wordListHtml);
    expect(result.markdown).toBe(
      [
        '- Prepare **vector artwork**',
        '  - Convert fonts to outlines',
        '- Check 3mm bleed',
        '1. Upload design files',
        '  1. Verify CMYK swatches',
        '2. Approve digital proof',
      ].join('\n')
    );

    const parsedBlocks = parseSafeMarkdownBlocks(result.markdown);
    expect(parsedBlocks).toHaveLength(2);
    expect(parsedBlocks[0].type).toBe('unordered_list');
    expect(parsedBlocks[1].type).toBe('ordered_list');
    if (parsedBlocks[0].type === 'unordered_list') {
      expect(parsedBlocks[0].items[0].children).toHaveLength(1);
    }
    if (parsedBlocks[1].type === 'ordered_list') {
      expect(parsedBlocks[1].items[0].children).toHaveLength(1);
    }
  });

  it('preserves 10+ hyperlinks accurately across paragraphs, headings, lists, and tables', () => {
    const urls = [
      'https://pressreadyart.com/vector-tracing',
      'https://pressreadyart.com/color-separation?ref=word&tier=pro',
      'https://pressreadyart.com/dtf-transfers',
      'https://pressreadyart.com/screen-printing',
      'https://pressreadyart.com/embroidery-digitizing',
      'https://pressreadyart.com/packaging-dielines',
      'https://en.wikipedia.org/wiki/Prepress_(printing)',
      'http://pressreadyart.com/legacy-guide',
      'mailto:support@pressreadyart.com',
      'tel:+18005550199',
      '/blog/cmyk-vs-rgb',
    ];

    const html = `
      <!--StartFragment-->
      <h2>Compare <a href="${urls[0]}"><span style="color:#0563C1;text-decoration:underline">Professional Vector Tracing Services</span></a></h2>
      <p class="MsoNormal">
        Combine <a href="${urls[1]}"><b>Color Separation</b></a> with <a href="${urls[2]}">DTF Transfers</a>,
        <a href="${urls[3]}">Screen Printing</a>, and <a href="${urls[4]}">Embroidery Digitizing</a>.
        Read <a href="${urls[6]}">Prepress Docs</a> or visit our <a href="${urls[7]}">Legacy Guide</a>.
      </p>
      <ul>
        <li>Packaging: <a href="${urls[5]}">Dieline Setup</a></li>
        <li>Internal: <a href="${urls[10]}">CMYK vs RGB</a></li>
      </ul>
      <table>
        <tr><th>Channel</th><th>Destination</th></tr>
        <tr><td>Email</td><td><a href="${urls[8]}">support@pressreadyart.com</a></td></tr>
        <tr><td>Phone</td><td><a href="${urls[9]}">Call Production Desk</a></td></tr>
      </table>
      <!--EndFragment-->
    `;

    const result = convertClipboardHtmlToMarkdown(html);
    expect(result.stats.links).toBe(11);
    expect(result.stats.tables).toBe(1);

    for (const url of urls) {
      expect(result.markdown).toContain(`(${url})`);
    }
    expect(result.markdown).toContain(
      '[Professional Vector Tracing Services](https://pressreadyart.com/vector-tracing)'
    );
    expect(result.markdown).toContain(
      '[**Color Separation**](https://pressreadyart.com/color-separation?ref=word&tier=pro)'
    );
    expect(result.markdown).toContain(
      '[Prepress Docs](https://en.wikipedia.org/wiki/Prepress_(printing))'
    );

    const blocks = parseSafeMarkdownBlocks(result.markdown);
    expect(blocks.some((b) => b.type === 'table')).toBe(true);
  });

  it('converts tables with formatted cells and escaped pipes while unwrapping bookmark anchors', () => {
    const html = `
      <!--StartFragment-->
      <p><a name="_Toc1042">Table Overview</a></p>
      <table>
        <thead>
          <tr><th>Option | Tier</th><th>Turnaround</th><th>Link</th></tr>
        </thead>
        <tbody>
          <tr>
            <td><strong>Rush</strong><br>24h Queue</td>
            <td>1 business day</td>
            <td><a href="https://pressreadyart.com/order">Order Now</a></td>
          </tr>
        </tbody>
      </table>
      <!--EndFragment-->
    `;

    const result = convertClipboardHtmlToMarkdown(html);
    expect(result.markdown).toContain('Table Overview');
    expect(result.markdown).not.toContain('_Toc1042');
    expect(result.markdown).toContain('| Option \\| Tier | Turnaround | Link |');
    expect(result.markdown).toContain('| --- | --- | --- |');
    expect(result.markdown).toContain(
      '| **Rush**<br>24h Queue | 1 business day | [Order Now](https://pressreadyart.com/order) |'
    );
  });

  it('strips dangerous scripts, style blocks, event handlers, iframes, and javascript/data URLs', () => {
    const maliciousHtml = `
      <html xmlns:w="urn:schemas-microsoft-com:office:word">
      <head><style>.MsoNormal { color: black; }</style></head>
      <body>
        <!--StartFragment-->
        <script>alert('xss')</script>
        <iframe src="https://evil.example.com"></iframe>
        <svg onload="alert(1)"><circle /></svg>
        <p class="MsoNormal" onclick="alert(2)">
          Safe intro <a href="javascript:alert(3)">Bad JS Link</a> and
          <a href="data:text/html,<script>alert(4)</script>">Bad Data Link</a> and
          <a href="https://pressreadyart.com/safe">Real Link</a>.
        </p>
        <!--EndFragment-->
      </body>
      </html>
    `;

    const result = convertClipboardHtmlToMarkdown(maliciousHtml);
    expect(result.markdown).not.toContain('<script');
    expect(result.markdown).not.toContain('alert(');
    expect(result.markdown).not.toContain('<iframe');
    expect(result.markdown).not.toContain('<svg');
    expect(result.markdown).not.toContain('onclick');
    expect(result.markdown).not.toContain('javascript:');
    expect(result.markdown).not.toContain('data:text/html');
    expect(result.markdown).toContain('Bad JS Link');
    expect(result.markdown).toContain('Bad Data Link');
    expect(result.markdown).toContain('[Real Link](https://pressreadyart.com/safe)');
  });
});

describe('Single WYSIWYG editor bidirectional conversion & long Word article round-trip', () => {
  it('round-trips a full 10+ paragraph Word article through Markdown -> WYSIWYG HTML -> Markdown cleanly', () => {
    const fullWordArticleHtml = `
      <html xmlns:w="urn:schemas-microsoft-com:office:word">
      <body>
      <!--StartFragment-->
      <p class="MsoTitle">Complete Packaging Artwork Guide for 2026</p>
      <p class="MsoSubtitle">Prepress specifications for global print production</p>
      <p class="MsoNormal">Opening paragraph introducing the workflow.</p>
      <p class="MsoNormal">Second paragraph covering packaging files. Over the last two years, digital proofs became mandatory.</p>
      <h2>1. Vector &amp; Typography Standards</h2>
      <p class="MsoNormal">Third paragraph with <strong>bold specs</strong>, <em>italic notes</em>, <u>spot coatings</u>, and <mark>highlighted checks</mark>.</p>
      <h3>1.1 Fonts &amp; Outlines</h3>
      <p class="MsoNormal">Fourth paragraph explaining curve conversion and <span style="text-decoration:line-through">embedded Truetype risks</span>.</p>
      <h4>1.1.1 Bleed Requirements</h4>
      <p class="MsoNormal">Fifth paragraph ready to go. Then the brand owner signs the final <a href="https://pressreadyart.com/proof-approval">Proof Portal</a>.</p>
      <ul>
        <li>Verify 3mm dieline bleed via <a href="https://pressreadyart.com/packaging-dielines">Dieline Tool</a></li>
        <li>Inspect spot white channels<ul><li>Check overprint settings</li></ul></li>
      </ul>
      <ol>
        <li>Upload clean PDF/X-4 master</li>
        <li>Confirm color targets in <a href="https://pressreadyart.com/color-separation">Color Studio</a></li>
      </ol>
      <p class="MsoQuote">Always verify ink coverage before plating.</p>
      <table>
        <thead><tr><th>Print Method</th><th>Minimum DPI</th><th>Reference</th></tr></thead>
        <tbody>
          <tr><td>Offset</td><td>300 DPI</td><td><a href="https://pressreadyart.com/offset">Offset Spec</a></td></tr>
          <tr><td>Screen</td><td>300 DPI</td><td><a href="/blog/screen-guide">Screen Guide</a></td></tr>
        </tbody>
      </table>
      <p class="MsoNormal">Sixth paragraph summarizing plate tolerances.</p>
      <p class="MsoNormal">Seventh paragraph covering spot Pantone matching.</p>
      <p class="MsoNormal">Eighth paragraph detailing shrink sleeve distortion.</p>
      <p class="MsoNormal">Ninth paragraph explaining corrugated flute compensation.</p>
      <p class="MsoNormal">Tenth concluding paragraph inviting inquiries at <a href="mailto:production@pressreadyart.com">production@pressreadyart.com</a>.</p>
      <!--EndFragment-->
      </body>
      </html>
    `;

    // Step 1: Word paste HTML -> stored Markdown
    const pasted = convertClipboardHtmlToMarkdown(fullWordArticleHtml);
    expect(pasted.stats.headings).toBe(5);
    expect(pasted.stats.links).toBe(6);
    expect(pasted.stats.tables).toBe(1);

    // Step 2: Stored Markdown -> Visual WYSIWYG HTML
    const editorHtml = markdownToSafeEditorHtml(pasted.markdown);
    expect(editorHtml).toContain('<h1>Complete Packaging Artwork Guide for 2026</h1>');
    expect(editorHtml).toContain('<h2>Prepress specifications for global print production</h2>');
    expect(editorHtml).toContain('<h3>1.1 Fonts &amp; Outlines</h3>');
    expect(editorHtml).toContain('<h4>1.1.1 Bleed Requirements</h4>');
    expect(editorHtml).toContain('<mark>highlighted checks</mark>');
    expect(editorHtml).toContain('<u>spot coatings</u>');
    expect(editorHtml).toContain('<s>embedded Truetype risks</s>');
    expect(editorHtml).toContain('<blockquote><p>Always verify ink coverage before plating.</p></blockquote>');
    expect(editorHtml).toContain('<a href="https://pressreadyart.com/proof-approval" target="_blank" rel="noopener noreferrer nofollow">Proof Portal</a>');
    expect(editorHtml).toContain('<a href="/blog/screen-guide">Screen Guide</a>');

    // Step 3: Serialize visual WYSIWYG DOM HTML back to Markdown (simulating Save / Update / Reopen)
    const reserializedMarkdown = serializeEditorHtmlToMarkdown(editorHtml);
    expect(reserializedMarkdown).not.toContain('files.Over');
    expect(reserializedMarkdown).not.toContain('go.Then');
    expect(reserializedMarkdown).toContain('Packaging Artwork Guide for 2026');
    expect(reserializedMarkdown).toContain('==highlighted checks==');
    expect(reserializedMarkdown).toContain('Sixth paragraph summarizing plate tolerances.\n\nSeventh paragraph covering spot Pantone matching.');

    // Step 4: Verify final rendered blog AST keeps every single block intact
    const blocks = parseSafeMarkdownBlocks(reserializedMarkdown);
    const headings = blocks.filter((b) => b.type === 'heading');
    const paragraphs = blocks.filter((b) => b.type === 'paragraph');
    expect(headings).toHaveLength(5);
    expect(paragraphs.length).toBeGreaterThanOrEqual(10);
    expect(blocks.some((b) => b.type === 'unordered_list')).toBe(true);
    expect(blocks.some((b) => b.type === 'ordered_list')).toBe(true);
    expect(blocks.some((b) => b.type === 'blockquote')).toBe(true);
    expect(blocks.some((b) => b.type === 'table')).toBe(true);
  });

  it('keeps WYSIWYG HTML helpers safe against XSS payloads in Markdown or plain text', () => {
    const htmlFromMd = markdownToSafeEditorHtml(
      'Click [bad](javascript:alert(1)) or [ok](https://pressreadyart.com)\n\n<img src=x onerror=alert(2)>'
    );
    expect(htmlFromMd).not.toContain('javascript:');
    expect(htmlFromMd).not.toContain('<img');
    expect(htmlFromMd).toContain('&lt;img src=x onerror=alert(2)&gt;');
    expect(htmlFromMd).toContain('<a href="https://pressreadyart.com"');

    const htmlFromPlain = plainTextToSafeEditorHtml('<script>alert(1)</script>\n\nSecond paragraph.');
    expect(htmlFromPlain).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p><p>Second paragraph.</p>');
  });
});

describe('Paste insertion at cursor selection', () => {
  it('inserts Word content at cursor position without overwriting unrelated text', () => {
    const existing = 'First section paragraph.\n\nLast section paragraph.';
    const cursorPos = 'First section paragraph.'.length;
    const html = `
      <html xmlns:w="urn:schemas-microsoft-com:office:word">
      <body><!--StartFragment--><h2>Inserted Guide</h2><p>With <a href="https://pressreadyart.com">link</a>.</p><!--EndFragment--></body>
      </html>
    `;

    const res = insertConvertedPasteAtSelection({
      currentValue: existing,
      selectionStart: cursorPos,
      selectionEnd: cursorPos,
      htmlClipboard: html,
      plainClipboard: 'Inserted Guide\nWith link.',
      preserveWordFormatting: true,
    });

    expect(res.intercepted).toBe(true);
    expect(res.nextValue).toBe(
      'First section paragraph.\n\n## Inserted Guide\n\nWith [link](https://pressreadyart.com).\n\nLast section paragraph.'
    );
  });

  it('inserts inline Word phrase smoothly mid-sentence without splitting paragraphs', () => {
    const existing = 'Explore our catalog today.';
    const selectionStart = 'Explore our '.length;
    const selectionEnd = 'Explore our catalog'.length;
    const html = `
      <html xmlns:w="urn:schemas-microsoft-com:office:word">
      <body><!--StartFragment--><a href="https://pressreadyart.com/vector-tracing"><b>Vector Tracing</b></a><!--EndFragment--></body>
      </html>
    `;

    const res = insertConvertedPasteAtSelection({
      currentValue: existing,
      selectionStart,
      selectionEnd,
      htmlClipboard: html,
      plainClipboard: 'Vector Tracing',
      preserveWordFormatting: true,
    });

    expect(res.intercepted).toBe(true);
    expect(res.nextValue).toBe(
      'Explore our [**Vector Tracing**](https://pressreadyart.com/vector-tracing) today.'
    );
  });

  it('falls back cleanly to plain text when Preserve Word Formatting is OFF or HTML is unavailable', () => {
    const wordHtml = `<p class="MsoHeading2">Word Title</p>`;

    const whenOff = insertConvertedPasteAtSelection({
      currentValue: '',
      selectionStart: 0,
      selectionEnd: 0,
      htmlClipboard: wordHtml,
      plainClipboard: 'Word Title',
      preserveWordFormatting: false,
    });
    expect(whenOff.intercepted).toBe(false);
    expect(whenOff.nextValue).toBe('Word Title');

    const whenNoHtml = insertConvertedPasteAtSelection({
      currentValue: 'Prefix ',
      selectionStart: 7,
      selectionEnd: 7,
      htmlClipboard: '',
      plainClipboard: 'plain paste',
      preserveWordFormatting: true,
    });
    expect(whenNoHtml.intercepted).toBe(false);
    expect(whenNoHtml.nextValue).toBe('Prefix plain paste');
  });

  it('ensures unsafe raw <u> attributes stay plain text in parseInlineMarkdown', () => {
    const tokens = parseInlineMarkdown('<u onclick="alert(1)">nope</u> and <u>safe</u>');
    expect(tokens).not.toContainEqual({ type: 'underline', text: 'nope' });
    expect(tokens).toContainEqual({ type: 'underline', text: 'safe' });
  });
});
