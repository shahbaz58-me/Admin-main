/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { NotificationProvider } from './context/NotificationContext';
import { OrderProvider, useOrders } from './context/OrderContext';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { OrdersBoard } from './components/OrdersBoard';
import { OrderDetailModal } from './components/OrderDetailModal';
import { ClientChatView } from './components/ClientChatView';
import { NotificationsView } from './components/NotificationsView';
import { AdminAllowlistView } from './components/AdminAllowlistView';
import { HostingGuideModal } from './components/HostingGuideModal';
import { NewOrderModal } from './components/NewOrderModal';
import { LoginScreen } from './components/LoginScreen';
import { NotificationToastStack } from './components/NotificationToastStack';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Order } from './types';
import { Menu } from 'lucide-react';
import { AdminBlogView } from './components/AdminBlogView';

function AdminAppContent() {
  const { user, isAdmin, loading } = useAuth();
  const { selectedOrder, setSelectedOrder } = useOrders();

  const [currentTab, setCurrentTab] = useState<string>('orders');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [isNewOrderOpen, setIsNewOrderOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [chatInitialOrderId, setChatInitialOrderId] = useState<string | undefined>(undefined);

  // Loading state
  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm font-medium text-slate-600">
        <div className="flex flex-col items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-emerald-600 text-white flex items-center justify-center font-extrabold font-mono text-base shadow-md animate-pulse">
            PR
          </div>
          <span>Verifying Studio Admin Authorization...</span>
        </div>
      </div>
    );
  }

  // Not logged in or unauthorized
  if (!user || !isAdmin) {
    return <LoginScreen />;
  }

  const handleOpenChatForOrder = (order: Order) => {
    setChatInitialOrderId(order.id);
    setCurrentTab('chat');
  };

  return (
    <div className="min-h-screen bg-[#F5F5F7] text-slate-900 flex flex-col lg:flex-row font-sans antialiased selection:bg-emerald-500/20">
      {/* Mobile Top App Bar for opening sidebar */}
      <div className="lg:hidden flex items-center justify-between px-5 py-3.5 bg-white/80 backdrop-blur-xl border-b border-black/[0.06] sticky top-0 z-30">
        <button
          onClick={() => setMobileSidebarOpen(true)}
          className="p-2 text-slate-600 hover:text-slate-900 rounded-xl hover:bg-black/[0.04] transition-colors cursor-pointer"
        >
          <Menu className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-emerald-600 text-white flex items-center justify-center font-bold text-xs shadow-xs">
            PR
          </div>
          <span className="text-sm font-semibold tracking-tight text-slate-900">Press Ready Art</span>
        </div>
        <div className="w-8" /> {/* spacer */}
      </div>

      {/* Main Sidebar */}
      <Sidebar
        currentTab={currentTab}
        setCurrentTab={setCurrentTab}
        mobileOpen={mobileSidebarOpen}
        setMobileOpen={setMobileSidebarOpen}
      />

      {/* Workspace Content Viewport */}
      <div className="flex-1 lg:pl-64 flex flex-col min-h-screen">
        <Header
          currentTab={currentTab}
          onOpenNewOrder={() => setIsNewOrderOpen(true)}
          onNavigateNotifications={() => setCurrentTab('notifications')}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
        />

        <main className="flex-1 p-5 sm:p-7 max-w-7xl w-full mx-auto">
          {currentTab === 'orders' && (
            <OrdersBoard
              onSelectOrder={(order) => setSelectedOrder(order)}
              onOpenChat={handleOpenChatForOrder}
              searchQuery={searchQuery}
            />
          )}

          {currentTab === 'chat' && (
            <ClientChatView
              onSelectOrder={(order) => setSelectedOrder(order)}
              initialOrderId={chatInitialOrderId}
            />
          )}

          {currentTab === 'notifications' && (
            <NotificationsView
              onSelectOrder={(order) => setSelectedOrder(order)}
            />
          )}

          {currentTab === 'team' && <AdminAllowlistView />}

          {currentTab === 'hosting' && <HostingGuideModal />}

          {currentTab === 'blog' && <AdminBlogView />}
        </main>
      </div>

      {/* Real-time Admin Toast Notifications */}
      <NotificationToastStack />

      {/* Order Detail & Brief Review Modal */}
      {selectedOrder && (
        <OrderDetailModal
          order={selectedOrder}
          onClose={() => setSelectedOrder(null)}
        />
      )}

      {/* New Order Intake Modal */}
      {isNewOrderOpen && (
        <NewOrderModal
          onClose={() => setIsNewOrderOpen(false)}
          onSuccess={() => {
            setIsNewOrderOpen(false);
          }}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <NotificationProvider>
          <OrderProvider>
            <AdminAppContent />
          </OrderProvider>
        </NotificationProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
