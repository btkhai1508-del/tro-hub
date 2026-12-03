import React, { lazy, Suspense, useEffect } from 'react';
import { HashRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { getRouteParams } from 'zmp-sdk/apis';
import { isZaloMiniApp } from './lib/platform';
import { AppProvider, useApp } from './context/AppContext';
import { ThemeProvider } from './context/ThemeContext';
import { routeLoaders } from './lib/routePreload';
import { Layout } from './components/Layout';
import { Background } from './components/Background';
import { PasswordUpdateModal } from './components/PasswordUpdateModal';
import { Icons3DDefs } from './components/Icons3D';
import { BrandIntro } from './components/BrandIntro';
import { AppErrorBoundary } from './components/AppErrorBoundary';

const Home = lazy(() => routeLoaders.home().then(module => ({ default: module.Home })));
const Utilities = lazy(() => routeLoaders.utilities().then(module => ({ default: module.Utilities })));
const InvoicesAndPayment = lazy(() => routeLoaders.invoices().then(module => ({ default: module.InvoicesAndPayment })));
const Contract = lazy(() => routeLoaders.contract().then(module => ({ default: module.Contract })));
const Profile = lazy(() => routeLoaders.profile().then(module => ({ default: module.Profile })));
const PaymentPage = lazy(() => routeLoaders.payment().then(module => ({ default: module.PaymentPage })));
const LaundryPage = lazy(() => routeLoaders.laundry().then(module => ({ default: module.LaundryPage })));
const LoginPage = lazy(() => routeLoaders.login().then(module => ({ default: module.LoginPage })));
const AdminPortal = lazy(() => routeLoaders.admin().then(module => ({ default: module.AdminPortal })));
const DeveloperPortal = lazy(() => routeLoaders.developer().then(module => ({ default: module.DeveloperPortal })));
const CccdPhoneScan = lazy(() => import('./components/CccdPhoneScan'));
const RegisterLinkPage = lazy(() => import('./components/RegisterLinkPage').then(module => ({ default: module.RegisterLinkPage })));
const PublicInvoicePage = lazy(() => import('./components/PublicInvoicePage').then(module => ({ default: module.PublicInvoicePage })));

function ProtectedRoute({ children }: { children: React.ReactElement }) {
  const { isAuthenticated, mustChangePassword } = useApp();
  const location = useLocation();

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  // Signed in with a temporary password from staff: a new password comes before any screen.
  if (mustChangePassword) return <ForcedPasswordChange />;

  return children;
}

function ForcedPasswordChange() {
  return (
    <div className="relative isolate min-h-svh">
      <Background login />
      <PasswordUpdateModal isOpen forced onClose={() => {}} />
    </div>
  );
}

function AdminRoleRoute() {
  const { profile } = useApp();
  if (profile.isDeveloper) return <Navigate to="/developer" replace />;
  return profile.isAdmin ? <AdminPortal /> : <Navigate to="/" replace />;
}

/** The Developer sells Trọ Hub: creates landlords and their houses. */
function DeveloperRoleRoute() {
  const { profile } = useApp();
  return profile.isDeveloper ? <DeveloperPortal /> : <Navigate to="/" replace />;
}

const homeFor = (profile: { isAdmin?: boolean; isDeveloper?: boolean }) =>
  profile.isDeveloper ? '/developer' : profile.isAdmin ? '/admin' : '/';

function AuthenticatedHomeRoute() {
  const { isAuthenticated, profile } = useApp();
  const location = useLocation();

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (profile.isAdmin) {
    return <Navigate to={homeFor(profile)} replace />;
  }

  return <Home />;
}

function PublicAuthRoute({ children }: { children: React.ReactElement }) {
  const { isAuthenticated, profile } = useApp();
  if (isAuthenticated) {
    return <Navigate to={homeFor(profile)} replace />;
  }
  return children;
}

/** The computer's QR opens "zalo.me/s/<app>/?cccdScan=<id>": go straight to the CCCD scan for that session. */
function CccdScanLink() {
  const navigate = useNavigate();
  useEffect(() => {
    let id = new URLSearchParams(window.location.search).get('cccdScan') || '';
    if (!id && isZaloMiniApp) {
      try {
        id = getRouteParams()?.cccdScan || '';
      } catch {}
    }
    if (id) navigate(`/cccd-scan/${encodeURIComponent(id)}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

function AppRoutes() {
  return (
    <>
    <CccdScanLink />
    <Routes>
      {/* Login & Registration Gateway */}
      <Route 
        path="/login" 
        element={
          <PublicAuthRoute>
            <LoginPage />
          </PublicAuthRoute>
        } 
      />

      {/* Admin Landlord Management Portal */}
      <Route 
        path="/admin" 
        element={
          <ProtectedRoute>
            <AdminRoleRoute />
          </ProtectedRoute>
        } 
      />

      {/* Developer: sells the service, creates landlords and houses */}
      <Route
        path="/developer/*"
        element={
          <ProtectedRoute>
            <DeveloperRoleRoute />
          </ProtectedRoute>
        }
      />

      <Route path="/user/*" element={<Navigate to="/" replace />} />

      {/* Opened on a phone from the QR a computer shows; works without logging in */}
      <Route path="/cccd-scan/:id" element={<CccdPhoneScan />} />

      {/* Public payment page of one invoice (QR on the printed invoice): no login, no menu, read-only */}
      <Route path="/pay/:token" element={<PublicInvoicePage />} />

      {/* Resident registration through the link the landlord sent (house + room fixed by the link); no login */}
      <Route path="/dang-ky/:token" element={<RegisterLinkPage />} />

      {/* Main Authenticated Layout matching root / */}
      <Route 
        path="/" 
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      >
        <Route index element={<AuthenticatedHomeRoute />} />
        
        {/* Tiện ích (VNeID Grid Style Hub) */}
        <Route path="utilities" element={<Utilities />} />
        
        {/* Hóa đơn & Thanh toán */}
        <Route path="invoices" element={<InvoicesAndPayment />} />
        
        {/* Dedicated QR Payment Window */}
        <Route path="payment" element={<PaymentPage />} />

        {/* Giặt Sấy Tự Động 24/7 (LaundryFlow) */}
        <Route path="laundry" element={LAUNDRY_OPEN ? <LaundryPage /> : <Navigate to="/utilities" replace />} />
        
        {/* Notifications redirect to Home */}
        <Route path="notifications" element={<Navigate to="/" replace />} />
        
        {/* Hợp đồng */}
        <Route path="contract" element={<Contract />} />
        
        {/* Cá nhân */}
        <Route path="profile" element={<Profile />} />
        
        {/* Fallback */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
    </>
  );
}

/** Laundry stays built but closed to residents until it launches. */
const LAUNDRY_OPEN = false;

export default function App() {
  return (
    <AppErrorBoundary>
    <ThemeProvider>
      <AppProvider>
        <Icons3DDefs />
        <BrandIntro />
        <HashRouter>
          {/* Match the intro veil while the first route chunk loads. */}
          <Suspense fallback={<div role="status" aria-label="Đang tải" className="route-loading fixed inset-0 flex items-center justify-center bg-[#f7f8fa] dark:bg-[#101114]"><span aria-hidden="true" className="route-loading-spinner"><span className="ui-spinner h-6 w-6" /></span></div>}>
            <AppRoutes />
          </Suspense>
        </HashRouter>
      </AppProvider>
    </ThemeProvider>
    </AppErrorBoundary>
  );
}
