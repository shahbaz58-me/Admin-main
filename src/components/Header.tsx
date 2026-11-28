import React, { useEffect, useRef, useState } from 'react';
import { Bell, Plus, Search } from 'lucide-react';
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
  const { unreadCount, notifications, markAsRead } = useNotifications();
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
      case 'hosting':
        return 'Free Deployment & Hosting Guide';
      default:
        return 'Admin Portal';
    }
  };

  return (
    <header className="sticky top-0 z-30 px-4 sm:px-6 py-3.5 sm:py-4 bg-white/95 backdrop-blur-md border-b border-slate-200 shadow-2xs space-y-3 md:space-y-0">
      <div className="flex items-center justify-between gap-4 sm:gap-6">
        <div className="flex items-center gap-3 min-w-0">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <span>Press Ready Art</span>
              <span aria-hidden="true" className="text-slate-300">/</span>
              <span className="text-emerald-700 font-semibold truncate">{getBreadcrumb()}</span>
            </div>
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 truncate mt-0.5">
              {getBreadcrumb()}
            </h1>
          </div>
        </div>

        <div className="flex-1 max-w-md hidden md:block">
          <div className="relative">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4.5 h-4.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search orders, clients, brief titles, descriptions..."
              className="w-full pl-10 pr-14 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:bg-white focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 transition-all shadow-2xs"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-slate-400 hover:text-slate-700 cursor-pointer"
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
              className="relative p-2.5 text-slate-600 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl transition-colors shadow-2xs cursor-pointer"
              title="Notifications"
              aria-label="Notifications"
              aria-expanded={showNotifMenu}
            >
              <Bell className="w-5 h-5" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 flex items-center justify-center min-w-5 h-5 px-1.5 text-xs font-bold text-white bg-emerald-600 rounded-full tabular-nums shadow-xs">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>

            {showNotifMenu && (
              <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white border border-slate-200 rounded-2xl shadow-xl py-2 z-50">
                <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-100">
                  <span className="text-sm font-bold text-slate-900">Notifications</span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowNotifMenu(false);
                      onNavigateNotifications();
                    }}
                    className="text-xs font-semibold text-emerald-700 hover:text-emerald-800 hover:underline transition-colors cursor-pointer"
                  >
                    View All ({notifications.length})
                  </button>
                </div>
                <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                  {notifications.length === 0 ? (
                    <div className="px-4 py-8 text-center text-sm text-slate-500">
                      No notifications yet.
                    </div>
                  ) : (
                    notifications.slice(0, 5).map((n) => (
                      <div
                        key={n.id}
                        onClick={() => {
                          markAsRead(n.id);
                          onNavigateNotifications();
                          setShowNotifMenu(false);
                        }}
                        className={`px-4 py-3 hover:bg-slate-50 cursor-pointer transition-colors ${
                          !n.read ? 'bg-emerald-50/50' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs text-slate-500">
                          <span className="font-semibold text-emerald-800 font-mono">{n.orderNumber}</span>
                          <span>
                            {new Date(n.createdAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                        <div className="text-sm font-semibold text-slate-900 mt-1">{n.title}</div>
                        <div className="text-xs text-slate-600 truncate mt-0.5">{n.message}</div>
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
            className="flex items-center gap-2 px-3.5 sm:px-4 py-2 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-all whitespace-nowrap shadow-sm hover:shadow-md cursor-pointer"
          >
            <Plus className="w-4.5 h-4.5 stroke-[2.5]" />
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
            placeholder="Search orders, clients, brief titles..."
            className="w-full pl-9 pr-14 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:bg-white focus:border-emerald-600"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>
      )}
    </header>
  );
};
