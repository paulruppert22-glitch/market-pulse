import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AlertsProvider } from './AlertsContext';
import { BottomNav } from './components/BottomNav';
import AlertsPage from './pages/AlertsPage';
import AnalysisPage from './pages/AnalysisPage';
import NewsPage from './pages/NewsPage';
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

export default function App() {
  return (
    <BrowserRouter>
      <AlertsProvider>
        <ScrollToTop />
        <div className="app-shell">
          <div className="ambient" aria-hidden="true" />
          <main className="app-main">
            <Routes>
              <Route path="/" element={<WatchlistPage />} />
              <Route path="/stock/:symbol" element={<StockPage />} />
              <Route path="/news" element={<NewsPage />} />
              <Route path="/alerts" element={<AlertsPage />} />
              <Route path="/analysis" element={<AnalysisPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </main>
          <BottomNav />
          <ToastHost />
        </div>
      </AlertsProvider>
    </BrowserRouter>
  );
}
