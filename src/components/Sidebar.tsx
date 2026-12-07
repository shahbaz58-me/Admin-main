import React from 'react';
import {
  Layers,
  MessageSquare,
  Bell,
  Shield,
  Cloud,
  BookOpen,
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
      id: 'blog',
      label: 'Blog Management',
      icon: BookOpen,
      badge: null,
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
        className={`fixed top-0 bottom-0 left-0 z-50 w-64 bg-white/95 backdrop-blur-2xl border-r border-black/[0.06] flex flex-col justify-between transition-transform duration-200 ease-in-out lg:translate-x-0 ${
          mobileOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="flex items-center justify-between px-5 py-4 border-b border-black/[0.05]">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-slate-900 flex items-center justify-center text-white font-bold text-xs shadow-xs">
                PR
              </div>
              <div>
                <div className="text-sm font-semibold tracking-tight text-slate-900 leading-tight">
                  Press Ready Art
                </div>
                <div className="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                  <span className="font-medium text-slate-600">Studio Admin</span>
                </div>
              </div>
            </div>
            <button
              onClick={() => setMobileOpen(false)}
              className="lg:hidden p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div
            className={`px-3 py-2 mx-3 mt-3 rounded-xl flex items-center justify-between text-xs ${
              syncError
                ? 'bg-rose-50/80 border border-rose-200/60 text-rose-800'
                : 'bg-black/[0.03] border border-black/[0.04] text-slate-600'
            }`}
          >
            <span
              className={`flex items-center gap-2 font-medium ${
                syncError ? 'text-rose-800' : 'text-slate-700'
              }`}
            >
              {syncError ? (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-600" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
              )}
              <span className="text-left font-medium">
                {syncError ? 'DB Sync Error' : 'Database Live'}
              </span>
            </span>
            <span
              className={`text-xs font-mono font-medium px-2 py-0.5 rounded-md ${
                syncError
                  ? 'text-rose-900 bg-rose-100'
                  : 'text-slate-600 bg-black/[0.04]'
              }`}
            >
              {orders.length} orders
            </span>
          </div>

          <nav className="px-3 py-3 space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = currentTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => handleNavClick(item.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-sm text-left transition-all cursor-pointer ${
                    isActive
                      ? 'bg-black/[0.07] text-slate-950 font-semibold'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-black/[0.03] font-medium'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-emerald-700' : 'text-slate-400'}`} />
                    <span className="text-left leading-snug">{item.label}</span>
                  </div>
                  {item.badge && (
                    <span
                      className={`shrink-0 text-[11px] px-2 py-0.5 rounded-full font-medium ${
                        isActive
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'bg-black/[0.05] text-slate-600'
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

        <div className="p-3 border-t border-black/[0.05] bg-black/[0.01]">
          <div className="p-2.5 rounded-2xl bg-white border border-black/[0.06] flex items-center justify-between shadow-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              {user?.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName || 'Admin'}
                  className="w-8 h-8 rounded-full border border-black/[0.08] shrink-0"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="w-8 h-8 rounded-full bg-slate-100 border border-black/[0.06] flex items-center justify-center text-xs font-bold text-slate-700 shrink-0">
                  {(adminEmail || 'A')[0].toUpperCase()}
                </div>
              )}
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900 truncate">
                  {user?.displayName || 'Admin'}
                </div>
                <div className="text-[11px] text-slate-500 truncate">
                  {adminEmail || ''}
                </div>
              </div>
            </div>

            <button
              onClick={signOut}
              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors shrink-0 cursor-pointer"
              title="Sign Out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>

          <div className="mt-2 px-1 flex items-center justify-between text-[11px] text-slate-400">
            <span className="capitalize font-medium">Role: {adminRole || 'admin'}</span>
            <span className="text-emerald-700 font-medium flex items-center gap-1">
              <Shield className="w-3 h-3 text-emerald-600" />
              Verified
            </span>
          </div>
        </div>
      </aside>
    </>
  );
};
