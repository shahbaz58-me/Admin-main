import React from 'react';
import {
  Layers,
  MessageSquare,
  Bell,
  Shield,
  Cloud,
  LogOut,
  X,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useNotifications } from '../context/NotificationContext';
import { useOrders } from '../context/OrderContext';

interface SidebarProps {
  currentTab: string;
  setCurrentTab: (tab: string) => void;
  mobileOpen: boolean;
  setMobileOpen: (open: boolean) => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentTab,
  setCurrentTab,
  mobileOpen,
  setMobileOpen,
}) => {
  const { user, adminEmail, adminRole, signOut } = useAuth();
  const { unreadCount } = useNotifications();
  const { orders, syncError } = useOrders();

  const pendingReviewCount = orders.filter(
    (o) => o.status === 'Under Review'
  ).length;
  const revisionRequestedCount = orders.filter(
    (o) => o.status === 'In Revision'
  ).length;

  const navItems = [
    {
      id: 'orders',
      label: 'Orders & Briefs',
      icon: Layers,
      badge:
        revisionRequestedCount > 0
          ? `${revisionRequestedCount} rev`
          : pendingReviewCount > 0
          ? `${pendingReviewCount} active`
          : null,
      badgeColor:
        revisionRequestedCount > 0
          ? 'text-rose-800 bg-rose-100 border-rose-200 font-bold'
          : 'text-emerald-800 bg-emerald-100 border-emerald-200',
    },
    {
      id: 'chat',
      label: 'Client Messages',
      icon: MessageSquare,
      badge: null,
    },
    {
      id: 'notifications',
      label: 'Notifications',
      icon: Bell,
      badge: unreadCount > 0 ? `${unreadCount}` : null,
      badgeColor: 'text-amber-800 bg-amber-100 border-amber-200',
    },
    {
      id: 'team',
      label: 'Admin Allowlist',
      icon: Shield,
      badge: 'Protected',
      badgeColor: 'text-emerald-700 bg-emerald-50 border-emerald-200',
    },
    {
      id: 'hosting',
      label: 'Free Hosting Guide',
      icon: Cloud,
      badge: null,
    },
  ];

  const handleNavClick = (id: string) => {
    setCurrentTab(id);
    setMobileOpen(false);
  };

  return (
    <>
      {mobileOpen && (
        <div
          onClick={() => setMobileOpen(false)}
          className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs z-40 lg:hidden"
        />
      )}

      <aside
        className={`fixed top-0 bottom-0 left-0 z-50 w-64 bg-white border-r border-slate-200 flex flex-col justify-between transition-transform duration-200 ease-in-out lg:translate-x-0 shadow-sm ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-emerald-600 flex items-center justify-center text-white font-extrabold text-base shadow-sm">
                PR
              </div>
              <div>
                <div className="text-base font-bold tracking-tight text-slate-900 leading-tight">
                  Press Ready Art
                </div>
                <div className="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                  <span className="font-medium text-emerald-700">Studio Admin</span>
                </div>
              </div>
            </div>
            <button
              onClick={() => setMobileOpen(false)}
              className="lg:hidden p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div
            className={`px-3 py-2.5 mx-3 mt-3.5 rounded-xl flex items-center justify-between text-xs ${
              syncError
                ? 'bg-rose-50 border border-rose-200 text-rose-800'
                : 'bg-emerald-50/70 border border-emerald-100 text-slate-700'
            }`}
          >
            <span
              className={`flex items-center gap-2 font-medium ${
                syncError ? 'text-rose-800' : 'text-emerald-800'
              }`}
            >
              {syncError ? (
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
              ) : (
                <CheckCircle2 className="w-4.5 h-4.5 shrink-0 text-emerald-600" />
              )}
              <span className="text-left">
                {syncError ? 'DB Sync Error' : 'Admin DB Live'}
              </span>
            </span>
            <span
              className={`text-xs font-mono font-semibold bg-white px-2 py-0.5 rounded-md border shadow-2xs ${
                syncError
                  ? 'text-rose-900 border-rose-200'
                  : 'text-emerald-900 border-emerald-200/60'
              }`}
            >
              {orders.length} orders
            </span>
          </div>

          <nav className="px-3 py-4 space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = currentTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => handleNavClick(item.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm text-left transition-all cursor-pointer ${
                    isActive
                      ? 'bg-emerald-50 text-emerald-900 font-semibold border border-emerald-200 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80 font-medium'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon className={`w-4.5 h-4.5 shrink-0 ${isActive ? 'text-emerald-700' : 'text-slate-400'}`} />
                    <span className="text-left leading-snug">{item.label}</span>
                  </div>
                  {item.badge && (
                    <span
                      className={`shrink-0 text-xs px-2 py-0.5 rounded-full border font-medium ${
                        item.badgeColor || 'text-slate-600 bg-slate-100 border-slate-200'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-3.5 border-t border-slate-100 bg-slate-50/70">
          <div className="p-2.5 rounded-xl bg-white border border-slate-200/80 flex items-center justify-between shadow-2xs">
            <div className="flex items-center gap-2.5 min-w-0">
              {user?.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName || 'Admin'}
                  className="w-9 h-9 rounded-full border border-slate-200 shrink-0"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="w-9 h-9 rounded-full bg-emerald-100 border border-emerald-200 flex items-center justify-center text-sm font-bold text-emerald-800 shrink-0">
                  {(adminEmail || 'A')[0].toUpperCase()}
                </div>
              )}
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 truncate">
                  {user?.displayName || 'Admin'}
                </div>
                <div className="text-xs text-slate-500 truncate">
                  {adminEmail || ''}
                </div>
              </div>
            </div>

            <button
              onClick={signOut}
              className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors shrink-0 cursor-pointer"
              title="Sign Out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>

          <div className="mt-2.5 px-1.5 flex items-center justify-between text-xs text-slate-500">
            <span className="capitalize font-medium">Role: {adminRole || 'admin'}</span>
            <span className="text-emerald-700 font-medium flex items-center gap-1 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200/60">
              <Shield className="w-3.5 h-3.5 text-emerald-600" />
              Verified
            </span>
          </div>
        </div>
      </aside>
    </>
  );
};
