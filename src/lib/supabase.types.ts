export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.1"
  }
  public: {
    Tables: {
      admin_audit_logs: {
        Row: {
          actor_user_id: string | null
          created_at: string
          details: NonNullable<Json>
          event_type: string
          id: string
          ip_hash: string | null
          user_agent: string | null
          username_attempted: string | null
        }
        ComputedFields: never
        Insert: {
          actor_user_id?: string | null
          created_at?: string
          details?: NonNullable<Json>
          event_type: string
          id?: string
          ip_hash?: string | null
          user_agent?: string | null
          username_attempted?: string | null
        }
        Update: {
          actor_user_id?: string | null
          created_at?: string
          details?: NonNullable<Json>
          event_type?: string
          id?: string
          ip_hash?: string | null
          user_agent?: string | null
          username_attempted?: string | null
        }
        Relationships: []
      }
      admin_auth_challenges: {
        Row: {
          challenge_id: string
          consumed_at: string
          expires_at: string
          ip_hash: string
        }
        ComputedFields: never
        Insert: {
          challenge_id: string
          consumed_at?: string
          expires_at: string
          ip_hash: string
        }
        Update: {
          challenge_id?: string
          consumed_at?: string
          expires_at?: string
          ip_hash?: string
        }
        Relationships: []
      }
      admin_invites: {
        Row: {
          created_at: string
          email: string
          id: string
          invited_by: string | null
          role: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          email: string
          id?: string
          invited_by?: string | null
          role: string
        }
        Update: {
          created_at?: string
          email?: string
          id?: string
          invited_by?: string | null
          role?: string
        }
        Relationships: []
      }
      admin_login_attempts: {
        Row: {
          bucket_key: string
          failed_count: number
          first_failed_at: string | null
          last_failed_at: string | null
          locked_until: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          bucket_key: string
          failed_count?: number
          first_failed_at?: string | null
          last_failed_at?: string | null
          locked_until?: string | null
          updated_at?: string
        }
        Update: {
          bucket_key?: string
          failed_count?: number
          first_failed_at?: string | null
          last_failed_at?: string | null
          locked_until?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      admins: {
        Row: {
          created_at: string
          email: string
          is_active: boolean
          role: string
          user_id: string
          username: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          email: string
          is_active?: boolean
          role?: string
          user_id: string
          username?: string | null
        }
        Update: {
          created_at?: string
          email?: string
          is_active?: boolean
          role?: string
          user_id?: string
          username?: string | null
        }
        Relationships: []
      }
      blog_posts: {
        Row: {
          author_id: string | null
          category: string
          content_markdown: string
          created_at: string
          excerpt: string
          featured_image_url: string | null
          id: string
          published_at: string | null
          seo_description: string
          seo_title: string
          slug: string
          status: string
          tags: string[]
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          author_id?: string | null
          category?: string
          content_markdown?: string
          created_at?: string
          excerpt?: string
          featured_image_url?: string | null
          id?: string
          published_at?: string | null
          seo_description?: string
          seo_title?: string
          slug: string
          status?: string
          tags?: string[]
          title: string
          updated_at?: string
        }
        Update: {
          author_id?: string | null
          category?: string
          content_markdown?: string
          created_at?: string
          excerpt?: string
          featured_image_url?: string | null
          id?: string
          published_at?: string | null
          seo_description?: string
          seo_title?: string
          slug?: string
          status?: string
          tags?: string[]
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      brief_admin_private: {
        Row: {
          brief_id: string
          internal_admin_notes: string
          last_email_error: string | null
          payment_reference: string | null
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          brief_id: string
          internal_admin_notes?: string
          last_email_error?: string | null
          payment_reference?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          brief_id?: string
          internal_admin_notes?: string
          last_email_error?: string | null
          payment_reference?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "brief_admin_private_brief_id_fkey"
            columns: ["brief_id"]
            isOneToOne: true
            referencedRelation: "briefs"
            referencedColumns: ["id"]
          },
        ]
      }
      briefs: {
        Row: {
          accepted_at: string | null
          accepted_by: string | null
          admin_notes: string | null
          brief_data: NonNullable<Json>
          client_email: string
          client_id: string
          client_name: string
          client_payment_reference: string | null
          created_at: string
          currency: string
          delivery_time: string | null
          id: string
          number_of_revisions: number | null
          order_number: string | null
          payment_instructions: string | null
          payment_link: string | null
          payment_status: string
          payment_verified_at: string | null
          payment_verified_by: string | null
          quote_amount: number | null
          revision_note: string | null
          revisions_used: number
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          accepted_at?: string | null
          accepted_by?: string | null
          admin_notes?: string | null
          brief_data?: NonNullable<Json>
          client_email: string
          client_id: string
          client_name?: string
          client_payment_reference?: string | null
          created_at?: string
          currency?: string
          delivery_time?: string | null
          id?: string
          number_of_revisions?: number | null
          order_number?: string | null
          payment_instructions?: string | null
          payment_link?: string | null
          payment_status?: string
          payment_verified_at?: string | null
          payment_verified_by?: string | null
          quote_amount?: number | null
          revision_note?: string | null
          revisions_used?: number
          status?: string
          updated_at?: string
        }
        Update: {
          accepted_at?: string | null
          accepted_by?: string | null
          admin_notes?: string | null
          brief_data?: NonNullable<Json>
          client_email?: string
          client_id?: string
          client_name?: string
          client_payment_reference?: string | null
          created_at?: string
          currency?: string
          delivery_time?: string | null
          id?: string
          number_of_revisions?: number | null
          order_number?: string | null
          payment_instructions?: string | null
          payment_link?: string | null
          payment_status?: string
          payment_verified_at?: string | null
          payment_verified_by?: string | null
          quote_amount?: number | null
          revision_note?: string | null
          revisions_used?: number
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      deliverables: {
        Row: {
          brief_id: string
          content_type: string
          created_at: string
          id: string
          idempotency_key: string | null
          is_preview: boolean
          name: string
          notes: string
          size_bytes: number | null
          storage_path: string
          uploaded_by: string
          version: number
        }
        ComputedFields: never
        Insert: {
          brief_id: string
          content_type?: string
          created_at?: string
          id?: string
          idempotency_key?: string | null
          is_preview?: boolean
          name: string
          notes?: string
          size_bytes?: number | null
          storage_path: string
          uploaded_by: string
          version?: number
        }
        Update: {
          brief_id?: string
          content_type?: string
          created_at?: string
          id?: string
          idempotency_key?: string | null
          is_preview?: boolean
          name?: string
          notes?: string
          size_bytes?: number | null
          storage_path?: string
          uploaded_by?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "deliverables_brief_id_fkey"
            columns: ["brief_id"]
            isOneToOne: false
            referencedRelation: "briefs"
            referencedColumns: ["id"]
          },
        ]
      }
      messages: {
        Row: {
          admin_read_at: string | null
          attachments: NonNullable<Json>
          brief_id: string
          client_read_at: string | null
          content: string
          created_at: string
          id: string
          idempotency_key: string | null
          kind: string
          sender_id: string
          sender_name: string
          sender_role: string
        }
        ComputedFields: never
        Insert: {
          admin_read_at?: string | null
          attachments?: NonNullable<Json>
          brief_id: string
          client_read_at?: string | null
          content?: string
          created_at?: string
          id?: string
          idempotency_key?: string | null
          kind?: string
          sender_id: string
          sender_name?: string
          sender_role: string
        }
        Update: {
          admin_read_at?: string | null
          attachments?: NonNullable<Json>
          brief_id?: string
          client_read_at?: string | null
          content?: string
          created_at?: string
          id?: string
          idempotency_key?: string | null
          kind?: string
          sender_id?: string
          sender_name?: string
          sender_role?: string
        }
        Relationships: [
          {
            foreignKeyName: "messages_brief_id_fkey"
            columns: ["brief_id"]
            isOneToOne: false
            referencedRelation: "briefs"
            referencedColumns: ["id"]
          },
        ]
      }
      notifications: {
        Row: {
          body: string
          brief_id: string | null
          created_at: string
          id: string
          read_at: string | null
          recipient_id: string
          title: string
          type: string
        }
        ComputedFields: never
        Insert: {
          body?: string
          brief_id?: string | null
          created_at?: string
          id?: string
          read_at?: string | null
          recipient_id: string
          title: string
          type: string
        }
        Update: {
          body?: string
          brief_id?: string | null
          created_at?: string
          id?: string
          read_at?: string | null
          recipient_id?: string
          title?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "notifications_brief_id_fkey"
            columns: ["brief_id"]
            isOneToOne: false
            referencedRelation: "briefs"
            referencedColumns: ["id"]
          },
        ]
      }
      order_events: {
        Row: {
          action: string
          actor_id: string | null
          actor_role: string
          brief_id: string
          created_at: string
          details: NonNullable<Json>
          id: string
          visible_to_client: boolean
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          actor_role: string
          brief_id: string
          created_at?: string
          details?: NonNullable<Json>
          id?: string
          visible_to_client?: boolean
        }
        Update: {
          action?: string
          actor_id?: string | null
          actor_role?: string
          brief_id?: string
          created_at?: string
          details?: NonNullable<Json>
          id?: string
          visible_to_client?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "order_events_brief_id_fkey"
            columns: ["brief_id"]
            isOneToOne: false
            referencedRelation: "briefs"
            referencedColumns: ["id"]
          },
        ]
      }
      order_messages: {
        Row: {
          attachment_url: string | null
          created_at: string
          id: string
          message: string
          order_id: string
          sender_id: string
        }
        ComputedFields: never
        Insert: {
          attachment_url?: string | null
          created_at?: string
          id?: string
          message: string
          order_id: string
          sender_id?: string
        }
        Update: {
          attachment_url?: string | null
          created_at?: string
          id?: string
          message?: string
          order_id?: string
          sender_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_messages_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_messages_sender_id_fkey"
            columns: ["sender_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      orders: {
        Row: {
          brief_files: NonNullable<Json>
          brief_text: string
          client_id: string
          created_at: string
          final_files: NonNullable<Json>
          id: string
          revision_count: number
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          brief_files?: NonNullable<Json>
          brief_text: string
          client_id?: string
          created_at?: string
          final_files?: NonNullable<Json>
          id?: string
          revision_count?: number
          status?: string
          updated_at?: string
        }
        Update: {
          brief_files?: NonNullable<Json>
          brief_text?: string
          client_id?: string
          created_at?: string
          final_files?: NonNullable<Json>
          id?: string
          revision_count?: number
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "orders_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_proofs: {
        Row: {
          brief_id: string
          created_at: string
          id: string
          idempotency_key: string | null
          reference: string
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          storage_path: string
          submitted_by: string
        }
        ComputedFields: never
        Insert: {
          brief_id: string
          created_at?: string
          id?: string
          idempotency_key?: string | null
          reference?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          storage_path: string
          submitted_by: string
        }
        Update: {
          brief_id?: string
          created_at?: string
          id?: string
          idempotency_key?: string | null
          reference?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          storage_path?: string
          submitted_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_proofs_brief_id_fkey"
            columns: ["brief_id"]
            isOneToOne: false
            referencedRelation: "briefs"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          email: string | null
          full_name: string | null
          id: string
          role: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          created_at?: string
          email?: string | null
          full_name?: string | null
          id: string
          role?: string
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          email?: string | null
          full_name?: string | null
          id?: string
          role?: string
          updated_at?: string
        }
        Relationships: []
      }
      reviews: {
        Row: {
          attachments: NonNullable<Json>
          author_id: string
          author_role: string
          brief_id: string
          content: string
          created_at: string
          id: string
          review_type: string
        }
        ComputedFields: never
        Insert: {
          attachments?: NonNullable<Json>
          author_id: string
          author_role: string
          brief_id: string
          content?: string
          created_at?: string
          id?: string
          review_type?: string
        }
        Update: {
          attachments?: NonNullable<Json>
          author_id?: string
          author_role?: string
          brief_id?: string
          content?: string
          created_at?: string
          id?: string
          review_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "reviews_brief_id_fkey"
            columns: ["brief_id"]
            isOneToOne: false
            referencedRelation: "briefs"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      admin_check_login_rate_limit: {
        Args: { p_bucket_keys: string[] }
        Returns: {
          is_locked: boolean
          retry_after_seconds: number
        }[]
      }
      admin_consume_auth_challenge: {
        Args: {
          p_challenge_id: string
          p_expires_at: string
          p_ip_hash: string
        }
        Returns: boolean
      }
      admin_create_brief: {
        Args: {
          p_brief_data?: Json
          p_client_email: string
          p_client_name: string
          p_currency?: string
          p_delivery_time?: string
          p_design_name: string
          p_number_of_revisions?: number
          p_payment_link?: string
          p_quote_amount?: number
        }
        Returns: {
          accepted_at: string | null
          accepted_by: string | null
          admin_notes: string | null
          brief_data: NonNullable<Json>
          client_email: string
          client_id: string
          client_name: string
          client_payment_reference: string | null
          created_at: string
          currency: string
          delivery_time: string | null
          id: string
          number_of_revisions: number | null
          order_number: string | null
          payment_instructions: string | null
          payment_link: string | null
          payment_status: string
          payment_verified_at: string | null
          payment_verified_by: string | null
          quote_amount: number | null
          revision_note: string | null
          revisions_used: number
          status: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "briefs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      admin_create_invite: {
        Args: { p_email: string; p_role: string }
        Returns: {
          created_at: string
          email: string
          id: string
          invited_by: string | null
          role: string
        }
        SetofOptions: {
          from: "*"
          to: "admin_invites"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      admin_create_notification: {
        Args: {
          p_body: string
          p_brief_id: string
          p_recipient_id: string
          p_title: string
          p_type: string
        }
        Returns: {
          body: string
          brief_id: string | null
          created_at: string
          id: string
          read_at: string | null
          recipient_id: string
          title: string
          type: string
        }
        SetofOptions: {
          from: "*"
          to: "notifications"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      admin_get_my_profile: {
        Args: Record<PropertyKey, never>
        Returns: {
          id: string
          role: string
          username: string
        }[]
      }
      admin_publish_delivery: {
        Args: {
          p_brief_id: string
          p_content_type: string
          p_idempotency_key?: string
          p_is_preview?: boolean
          p_name: string
          p_notes?: string
          p_publish_for_review?: boolean
          p_size_bytes: number
          p_storage_path: string
        }
        Returns: {
          brief_id: string
          content_type: string
          created_at: string
          id: string
          idempotency_key: string | null
          is_preview: boolean
          name: string
          notes: string
          size_bytes: number | null
          storage_path: string
          uploaded_by: string
          version: number
        }
        SetofOptions: {
          from: "*"
          to: "deliverables"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      admin_record_login_failure: {
        Args: { p_bucket_keys: string[] }
        Returns: {
          is_locked: boolean
          retry_after_seconds: number
        }[]
      }
      admin_reset_login_attempts: {
        Args: { p_bucket_keys: string[] }
        Returns: undefined
      }
      admin_resolve_login_target: {
        Args: { p_username: string }
        Returns: {
          admin_role: string
          admin_user_id: string
          auth_email: string
          canonical_username: string
        }[]
      }
      admin_review_brief: {
        Args: { p_brief_id: string; p_review_notes?: string }
        Returns: {
          accepted_at: string | null
          accepted_by: string | null
          admin_notes: string | null
          brief_data: NonNullable<Json>
          client_email: string
          client_id: string
          client_name: string
          client_payment_reference: string | null
          created_at: string
          currency: string
          delivery_time: string | null
          id: string
          number_of_revisions: number | null
          order_number: string | null
          payment_instructions: string | null
          payment_link: string | null
          payment_status: string
          payment_verified_at: string | null
          payment_verified_by: string | null
          quote_amount: number | null
          revision_note: string | null
          revisions_used: number
          status: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "briefs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      admin_review_payment_proof: {
        Args: { p_decision: string; p_proof_id: string }
        Returns: {
          brief_id: string
          created_at: string
          id: string
          idempotency_key: string | null
          reference: string
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          storage_path: string
          submitted_by: string
        }
        SetofOptions: {
          from: "*"
          to: "payment_proofs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      admin_revoke_admin: { Args: { p_user_id: string }; Returns: undefined }
      admin_send_payment_request: {
        Args: {
          p_amount: number
          p_brief_id: string
          p_currency: string
          p_delivery_time: string
          p_number_of_revisions: number
          p_payment_instructions: string
          p_payment_link: string
          p_quote_breakdown: string
          p_review_notes: string
        }
        Returns: {
          accepted_at: string | null
          accepted_by: string | null
          admin_notes: string | null
          brief_data: NonNullable<Json>
          client_email: string
          client_id: string
          client_name: string
          client_payment_reference: string | null
          created_at: string
          currency: string
          delivery_time: string | null
          id: string
          number_of_revisions: number | null
          order_number: string | null
          payment_instructions: string | null
          payment_link: string | null
          payment_status: string
          payment_verified_at: string | null
          payment_verified_by: string | null
          quote_amount: number | null
          revision_note: string | null
          revisions_used: number
          status: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "briefs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      admin_start_order: {
        Args: { p_brief_id: string }
        Returns: {
          accepted_at: string | null
          accepted_by: string | null
          admin_notes: string | null
          brief_data: NonNullable<Json>
          client_email: string
          client_id: string
          client_name: string
          client_payment_reference: string | null
          created_at: string
          currency: string
          delivery_time: string | null
          id: string
          number_of_revisions: number | null
          order_number: string | null
          payment_instructions: string | null
          payment_link: string | null
          payment_status: string
          payment_verified_at: string | null
          payment_verified_by: string | null
          quote_amount: number | null
          revision_note: string | null
          revisions_used: number
          status: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "briefs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      admin_update_brief_status: {
        Args: { p_brief_id: string; p_note?: string; p_status: string }
        Returns: {
          accepted_at: string | null
          accepted_by: string | null
          admin_notes: string | null
          brief_data: NonNullable<Json>
          client_email: string
          client_id: string
          client_name: string
          client_payment_reference: string | null
          created_at: string
          currency: string
          delivery_time: string | null
          id: string
          number_of_revisions: number | null
          order_number: string | null
          payment_instructions: string | null
          payment_link: string | null
          payment_status: string
          payment_verified_at: string | null
          payment_verified_by: string | null
          quote_amount: number | null
          revision_note: string | null
          revisions_used: number
          status: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "briefs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      admin_update_private_brief_notes: {
        Args: { p_brief_id: string; p_notes: string }
        Returns: undefined
      }
      client_accept_delivery: {
        Args: { p_brief_id: string }
        Returns: {
          accepted_at: string | null
          accepted_by: string | null
          admin_notes: string | null
          brief_data: NonNullable<Json>
          client_email: string
          client_id: string
          client_name: string
          client_payment_reference: string | null
          created_at: string
          currency: string
          delivery_time: string | null
          id: string
          number_of_revisions: number | null
          order_number: string | null
          payment_instructions: string | null
          payment_link: string | null
          payment_status: string
          payment_verified_at: string | null
          payment_verified_by: string | null
          quote_amount: number | null
          revision_note: string | null
          revisions_used: number
          status: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "briefs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      client_add_reference_files: {
        Args: { p_brief_id: string; p_files: Json }
        Returns: {
          accepted_at: string | null
          accepted_by: string | null
          admin_notes: string | null
          brief_data: NonNullable<Json>
          client_email: string
          client_id: string
          client_name: string
          client_payment_reference: string | null
          created_at: string
          currency: string
          delivery_time: string | null
          id: string
          number_of_revisions: number | null
          order_number: string | null
          payment_instructions: string | null
          payment_link: string | null
          payment_status: string
          payment_verified_at: string | null
          payment_verified_by: string | null
          quote_amount: number | null
          revision_note: string | null
          revisions_used: number
          status: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "briefs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      client_archive_brief: {
        Args: { p_brief_id: string }
        Returns: {
          accepted_at: string | null
          accepted_by: string | null
          admin_notes: string | null
          brief_data: NonNullable<Json>
          client_email: string
          client_id: string
          client_name: string
          client_payment_reference: string | null
          created_at: string
          currency: string
          delivery_time: string | null
          id: string
          number_of_revisions: number | null
          order_number: string | null
          payment_instructions: string | null
          payment_link: string | null
          payment_status: string
          payment_verified_at: string | null
          payment_verified_by: string | null
          quote_amount: number | null
          revision_note: string | null
          revisions_used: number
          status: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "briefs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      client_log_order_event: {
        Args: { p_action: string; p_brief_id: string; p_details: Json }
        Returns: {
          action: string
          actor_id: string | null
          actor_role: string
          brief_id: string
          created_at: string
          details: NonNullable<Json>
          id: string
          visible_to_client: boolean
        }
        SetofOptions: {
          from: "*"
          to: "order_events"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      client_request_revision: {
        Args: { p_brief_id: string; p_note: string }
        Returns: {
          accepted_at: string | null
          accepted_by: string | null
          admin_notes: string | null
          brief_data: NonNullable<Json>
          client_email: string
          client_id: string
          client_name: string
          client_payment_reference: string | null
          created_at: string
          currency: string
          delivery_time: string | null
          id: string
          number_of_revisions: number | null
          order_number: string | null
          payment_instructions: string | null
          payment_link: string | null
          payment_status: string
          payment_verified_at: string | null
          payment_verified_by: string | null
          quote_amount: number | null
          revision_note: string | null
          revisions_used: number
          status: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "briefs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      client_submit_review: {
        Args: {
          p_brief_id: string
          p_comment: string
          p_headline: string
          p_rating: number
        }
        Returns: {
          accepted_at: string | null
          accepted_by: string | null
          admin_notes: string | null
          brief_data: NonNullable<Json>
          client_email: string
          client_id: string
          client_name: string
          client_payment_reference: string | null
          created_at: string
          currency: string
          delivery_time: string | null
          id: string
          number_of_revisions: number | null
          order_number: string | null
          payment_instructions: string | null
          payment_link: string | null
          payment_status: string
          payment_verified_at: string | null
          payment_verified_by: string | null
          quote_amount: number | null
          revision_note: string | null
          revisions_used: number
          status: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "briefs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      client_update_brief_details: {
        Args: {
          p_artwork_complexity: string
          p_brief_id: string
          p_description: string
          p_number_of_items: number
          p_print_method: string
          p_service_category: string
          p_specs: string
          p_title: string
        }
        Returns: {
          accepted_at: string | null
          accepted_by: string | null
          admin_notes: string | null
          brief_data: NonNullable<Json>
          client_email: string
          client_id: string
          client_name: string
          client_payment_reference: string | null
          created_at: string
          currency: string
          delivery_time: string | null
          id: string
          number_of_revisions: number | null
          order_number: string | null
          payment_instructions: string | null
          payment_link: string | null
          payment_status: string
          payment_verified_at: string | null
          payment_verified_by: string | null
          quote_amount: number | null
          revision_note: string | null
          revisions_used: number
          status: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "briefs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      is_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      log_admin_audit_event: {
        Args: { p_details?: Json; p_event_type: string }
        Returns: undefined
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
