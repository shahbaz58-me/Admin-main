import React, { useEffect, useRef, useState } from 'react';
import { Bell, Plus, Search, Volume2, VolumeX } from 'lucide-react';
import { useNotifications } from '../context/NotificationContext';

interface HeaderProps {
  currentTab: string;
  onOpenNewOrder: () => void;
  onNavigateNotifications: () => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
}

export const Header: React.FC<HeaderProps> = ({
  currentTab,
  onOpenNewOrder,
  onNavigateNotifications,
  searchQuery,
  setSearchQuery,
}) => {
  const { unreadCount, notifications, markAsRead, soundEnabled, setSoundEnabled } = useNotifications();
  const [showNotifMenu, setShowNotifMenu] = useState(false);
  const notifContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!showNotifMenu) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (notifContainerRef.current && !notifContainerRef.current.contains(e.target as Node)) {
        setShowNotifMenu(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowNotifMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [showNotifMenu]);

  const getBreadcrumb = () => {
    switch (currentTab) {
      case 'orders':
        return 'Orders & Artwork Briefs';
      case 'chat':
        return 'Client Messaging & Live Review';
      case 'notifications':
        return 'System & Order Notifications';
      case 'team':
        return 'Admin Access & Allowlist';
      case 'blog':
        return 'Blog Management';
      case 'hosting':
        return 'Free Deployment & Hosting Guide';
      default:
        return 'Admin Portal';
    }
  };

  return (
    <header className="sticky top-0 z-30 px-5 sm:px-8 py-3.5 bg-[#F5F5F7]/85 backdrop-blur-2xl border-b border-black/[0.06] space-y-3 md:space-y-0">
      <div className="flex items-center justify-between gap-4 sm:gap-6">
        <div className="flex items-center gap-3 min-w-0">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
              <span>Press Ready Art</span>
              <span aria-hidden="true" className="text-slate-300">/</span>
              <span className="text-slate-700 font-medium truncate">{getBreadcrumb()}</span>
            </div>
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 truncate mt-0.5">
              {getBreadcrumb()}
            </h1>
          </div>
        </div>

        <div className="flex-1 max-w-md hidden md:block">
          <div className="relative">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search orders, clients, brief specs..."
              className="w-full pl-10 pr-14 py-2 text-sm bg-black/[0.04] hover:bg-black/[0.06] border border-black/[0.04] rounded-full text-slate-900 placeholder-slate-400 focus:outline-none focus:bg-white focus:ring-4 focus:ring-black/[0.04] transition-all"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-medium text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
          <div className="relative" ref={notifContainerRef}>
            <button
              type="button"
              onClick={() => setShowNotifMenu((prev) => !prev)}
              className="relative p-2.5 text-slate-600 hover:text-slate-900 bg-white border border-black/[0.06] rounded-xl transition-all shadow-2xs hover:shadow-xs cursor-pointer"
              title="Notifications"
              aria-label="Notifications"
              aria-expanded={showNotifMenu}
            >
              <Bell className="w-4.5 h-4.5" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 flex items-center justify-center min-w-4.5 h-4.5 px-1 text-[10px] font-bold text-white bg-rose-500 rounded-full tabular-nums shadow-xs">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>

            {showNotifMenu && (
              <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white/95 backdrop-blur-2xl border border-black/[0.08] rounded-2xl shadow-xl py-2 z-50">
                <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-black/[0.05]">
                  <span className="text-sm font-semibold text-slate-900">Notifications</span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setSoundEnabled(!soundEnabled)}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
                      title={soundEnabled ? 'Mute in-app notification sound' : 'Enable in-app notification sound'}
                      aria-label={soundEnabled ? 'Mute notification sound' : 'Enable notification sound'}
                    >
                      {soundEnabled ? <Volume2 className="w-3.5 h-3.5 text-emerald-700" /> : <VolumeX className="w-3.5 h-3.5" />}
                      <span>{soundEnabled ? 'Sound On' : 'Sound Off'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowNotifMenu(false);
                        onNavigateNotifications();
                      }}
                      className="text-xs font-medium text-emerald-700 hover:underline transition-colors cursor-pointer"
                    >
                      View All ({notifications.length})
                    </button>
                  </div>
                </div>
                <div className="max-h-80 overflow-y-auto divide-y divide-black/[0.04]">
                  {notifications.length === 0 ? (
                    <div className="px-4 py-8 text-center text-sm text-slate-400">
                      No notifications yet.
                    </div>
                  ) : (
                    notifications.slice(0, 5).map((n) => (
                      <div
                        key={n.id}
                        onClick={() => {
                          void markAsRead(n.id).catch(() => {});
                          onNavigateNotifications();
                          setShowNotifMenu(false);
                        }}
                        className={`px-4 py-3 hover:bg-black/[0.02] cursor-pointer transition-colors ${
                          !n.read ? 'bg-emerald-50/50' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs text-slate-400">
                          <span className="font-semibold text-slate-900 font-mono">{n.orderNumber}</span>
                          <span>
                            {new Date(n.createdAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                        <div className="text-sm font-medium text-slate-900 mt-1">{n.title}</div>
                        <div className="text-xs text-slate-500 truncate mt-0.5">{n.message}</div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onOpenNewOrder}
            className="flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-xl transition-all whitespace-nowrap shadow-xs hover:shadow cursor-pointer"
          >
            <Plus className="w-4 h-4 stroke-[2.5]" />
            <span>New Brief</span>
          </button>
        </div>
      </div>

      {currentTab === 'orders' && (
        <div className="md:hidden relative">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search orders, clients, brief specs..."
            className="w-full pl-9 pr-14 py-2 text-sm bg-black/[0.04] border border-black/[0.04] rounded-full text-slate-900 placeholder-slate-400 focus:outline-none focus:bg-white"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-medium text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>
      )}
    </header>
  );
};
