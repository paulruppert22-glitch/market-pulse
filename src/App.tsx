import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AlertsProvider } from './AlertsContext';
import { AuthProvider, useAuth } from './AuthContext';
import { WatchlistProvider } from './WatchlistContext';
import { BottomNav } from './components/BottomNav';
import AccountPage from './pages/AccountPage';
import AlertsPage from './pages/AlertsPage';
import AnalysisPage from './pages/AnalysisPage';
import AuthScreen, { AuthSplash } from './pages/AuthScreen';
import ChartsPage from './pages/ChartsPage';
import IdeasPage from './pages/IdeasPage';
import NewsletterPage from './pages/NewsletterPage';
import NewsPage from './pages/NewsPage';
import PortfolioPage from './pages/PortfolioPage';
import SettingsPage from './pages/SettingsPage';
import StockPage from './pages/StockPage';
import WatchlistPage from './pages/WatchlistPage';
import { ToastHost } from './toast';

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

function SignedInApp({ userId }: { userId: string }) {
  return (
    <WatchlistProvider key={userId}>
      <AlertsProvider>
        <ScrollToTop />
        <div className="app-shell">
          <div className="ambient" aria-hidden="true" />
          <main className="app-main">
            <Routes>
              <Route path="/" element={<WatchlistPage />} />
              <Route path="/stock/:symbol" element={<StockPage />} />
              <Route path="/charts" element={<ChartsPage />} />
              <Route path="/charts/:symbol" element={<ChartsPage />} />
              <Route path="/portfolio" element={<PortfolioPage />} />
              <Route path="/news" element={<NewsPage />} />
              <Route path="/alerts" element={<AlertsPage />} />
              <Route path="/analysis" element={<AnalysisPage />} />
              <Route path="/ideas" element={<IdeasPage />} />
              <Route path="/newsletter" element={<NewsletterPage />} />
              <Route path="/account" element={<AccountPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </main>
          <BottomNav />
          <ToastHost />
        </div>
      </AlertsProvider>
    </WatchlistProvider>
  );
}

function AuthGate() {
  const { user, loading } = useAuth();
  if (loading) return <AuthSplash />;
  if (!user) return <AuthScreen />;
  return <SignedInApp userId={user.id} />;
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AuthGate />
      </AuthProvider>
    </BrowserRouter>
  );
}
