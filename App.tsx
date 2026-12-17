import React, { useState, useEffect } from 'react';
import {
  AppNotification,
  AssignedOfficerInfo,
  Complaint,
  ComplaintStatus,
  MunicipalOfficer,
  PriorityLevel,
  UserProfile,
  UserRole,
} from './types';
import { api } from './services/api';
import { authService } from './services/auth';
import { analytics } from './services/analytics';
import {
  firebaseService,
  formatFirestoreErrorMessage,
  testFirestoreConnection,
} from './services/firebase';
import { Navbar } from './components/layout/Navbar';
import { LandingPage } from './components/landing/LandingPage';
import { CitizenDashboard } from './components/citizen/CitizenDashboard';
import { MyComplaints } from './components/citizen/MyComplaints';
import { ReportIssueModal } from './components/citizen/ReportIssueModal';
import { MultilingualAssistantModal } from './components/citizen/MultilingualAssistantModal';
import { AdminDashboard } from './components/admin/AdminDashboard';
import { OfficerPortal } from './components/officer/OfficerPortal';
import { ComplaintDetailModal } from './components/admin/ComplaintDetailModal';
import { PrivacyConsentBanner } from './components/common/PrivacyConsentBanner';
import { ContactPage } from './components/contact/ContactPage';
import { GoogleAuthPage } from './components/auth/GoogleAuthPage';
import { Eye, ShieldAlert, X } from 'lucide-react';

export default function App() {
  const [currentView, setCurrentView] = useState<
    | 'landing'
    | 'citizen-dashboard'
    | 'my-complaints'
    | 'report'
    | 'admin-dashboard'
    | 'officer-dashboard'
    | 'auth'
    | 'contact'
  >('landing');

  // Authentication State (Strictly driven by Firebase Auth + Firestore /admins & /officers registries)
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [isAuthReady, setIsAuthReady] = useState<boolean>(false);
  const [pendingTargetView, setPendingTargetView] = useState<
    'citizen-dashboard' | 'my-complaints' | 'admin-dashboard' | 'officer-dashboard'
  >('citizen-dashboard');
  const [accessError, setAccessError] = useState<string | null>(null);

  const [userRole, setUserRole] = useState<UserRole>('citizen');
  const [language, setLanguage] = useState<string>('en');

  // Complaints State (Real-time Firestore subscription as the single source of truth)
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [officers, setOfficers] = useState<MunicipalOfficer[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  // Modals
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);
  const [isAssistantModalOpen, setIsAssistantModalOpen] = useState(false);
  const [selectedComplaint, setSelectedComplaint] = useState<Complaint | null>(null);

  // Notifications State (Real-time Firestore subscription)
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [notificationError, setNotificationError] = useState<string | null>(null);
  const [isUpdatingNotifications, setIsUpdatingNotifications] = useState(false);

  // Secure Complaint Deep-Link (?complaintId=HYD-...)
  const [deepLinkComplaintId, setDeepLinkComplaintId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const raw = new URLSearchParams(window.location.search).get('complaintId');
    return raw && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.trim()) ? raw.trim() : null;
  });

  const isVerifiedAdmin = Boolean(isAuthenticated && user?.role === 'admin');
  const isVerifiedOfficer = Boolean(isAuthenticated && user?.role === 'officer');

  // Connect real-time Firestore subscription when auth changes
  useEffect(() => {
    testFirestoreConnection();

    let unsubscribeComplaints: (() => void) | null = null;
    let unsubscribeNotifications: (() => void) | null = null;
    let unsubscribeOfficers: (() => void) | null = null;

    const unsubscribeAuth = authService.initAuthListener((changedUser) => {
      setIsAuthReady(true);

      if (unsubscribeComplaints) {
        unsubscribeComplaints();
        unsubscribeComplaints = null;
      }
      if (unsubscribeNotifications) {
        unsubscribeNotifications();
        unsubscribeNotifications = null;
      }
      if (unsubscribeOfficers) {
        unsubscribeOfficers();
        unsubscribeOfficers = null;
      }

      if (changedUser) {
        const verifiedAdmin = changedUser.role === 'admin';
        setUser(changedUser);
        setIsAuthenticated(true);
        setUserRole(changedUser.role);
        setIsLoading(true);
        setAccessError(null);
        setNotificationError(null);

        unsubscribeComplaints = firebaseService.subscribeToComplaints(
          changedUser,
          (liveList) => {
            setComplaints(liveList);
            setIsLoading(false);
          },
          (err) => {
            setIsLoading(false);
            setAccessError(
              formatFirestoreErrorMessage(err, 'Failed to synchronize complaints from Cloud Firestore.')
            );
          }
        );

        unsubscribeNotifications = api.subscribeToNotifications(
          changedUser.id,
          (liveNotifs) => {
            setNotifications(liveNotifs);
          },
          (err) => {
            setNotificationError(
              formatFirestoreErrorMessage(err, 'Failed to synchronize in-app notifications.')
            );
          }
        );

        if (verifiedAdmin) {
          unsubscribeOfficers = api.subscribeToOfficers(
            (liveOfficers) => {
              setOfficers(liveOfficers);
            },
            (err) => {
              setAccessError(
                formatFirestoreErrorMessage(err, 'Failed to synchronize municipal staff directory.')
              );
            }
          );
        } else {
          setOfficers([]);
        }
      } else {
        setUser(null);
        setIsAuthenticated(false);
        setUserRole('citizen');
        setComplaints([]);
        setOfficers([]);
        setNotifications([]);
        setIsNotificationsOpen(false);
        setNotificationError(null);
        setSelectedComplaint(null);
        setIsLoading(false);
      }
    });

    return () => {
      unsubscribeAuth();
      if (unsubscribeComplaints) {
        unsubscribeComplaints();
      }
      if (unsubscribeNotifications) {
        unsubscribeNotifications();
      }
      if (unsubscribeOfficers) {
        unsubscribeOfficers();
      }
    };
  }, []);

  // Keep open ComplaintDetailModal synchronized with live Firestore updates
  useEffect(() => {
    if (!selectedComplaint) return;
    const latest = complaints.find((c) => c.id === selectedComplaint.id);
    if (latest && latest !== selectedComplaint) {
      setSelectedComplaint(latest);
    }
  }, [complaints, selectedComplaint?.id]);

  // Resolve secure email deep-link (?complaintId=...) after auth & RBAC verification
  useEffect(() => {
    if (!isAuthReady || !deepLinkComplaintId) return;

    if (!isAuthenticated || !user) {
      setCurrentView('auth');
      return;
    }

    const targetId = deepLinkComplaintId;
    setDeepLinkComplaintId(null);

    const targetView =
      user.role === 'admin'
        ? 'admin-dashboard'
        : user.role === 'officer'
        ? 'officer-dashboard'
        : 'my-complaints';
    setCurrentView(targetView);

    const localMatch = complaints.find((c) => c.id === targetId);
    if (localMatch) {
      setSelectedComplaint(localMatch);
    } else {
      api
        .getComplaintById(targetId)
        .then((fetched) => {
          setSelectedComplaint(fetched);
        })
        .catch((err) => {
          setAccessError(
            formatFirestoreErrorMessage(
              err,
              `Unable to open complaint ${targetId}. Access is restricted to the reporting citizen, assigned officer, or GHMC administrators.`
            )
          );
        });
    }

    if (typeof window !== 'undefined') {
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.delete('complaintId');
      window.history.replaceState({}, '', `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`);
    }
  }, [isAuthReady, isAuthenticated, user, deepLinkComplaintId]);

  // Track page views on route changes
  useEffect(() => {
    const titles: Record<string, string> = {
      landing: 'UrbanEye AI - Civic Grievance Portal',
      'citizen-dashboard': 'Citizen Portal · Hyderabad Grievance Dashboard',
      'my-complaints': 'Track Grievances & Status',
      'admin-dashboard': 'Municipal Command & Ward Dispatch Console',
      'officer-dashboard': 'Field Officer Work Order Portal · UrbanEye AI',
      auth: 'Google Sign In · UrbanEye AI',
      contact: 'Contact & Municipal Feedback Desk · UrbanEye AI',
    };
    analytics.trackPageView(`/${currentView}`, titles[currentView] || 'UrbanEye AI');
  }, [currentView]);

  // Google Login Success Handler
  const handleLoginSuccess = (authenticatedUser: UserProfile) => {
    const verifiedAdmin = authenticatedUser.role === 'admin';
    const verifiedOfficer = authenticatedUser.role === 'officer';
    setUser(authenticatedUser);
    setIsAuthenticated(true);
    setUserRole(authenticatedUser.role);

    if (pendingTargetView === 'admin-dashboard' && !verifiedAdmin) {
      setAccessError('Signed in without admin privileges. Municipal Admin Console requires a verified /admins registry record.');
      setCurrentView(verifiedOfficer ? 'officer-dashboard' : 'citizen-dashboard');
      return;
    }

    if (pendingTargetView === 'officer-dashboard' && !verifiedOfficer && !verifiedAdmin) {
      setAccessError('Signed in as Citizen. Field Officer Portal requires an active verified /officers account.');
      setCurrentView('citizen-dashboard');
      return;
    }

    setAccessError(null);
    const defaultRoleView = verifiedAdmin
      ? 'admin-dashboard'
      : verifiedOfficer
      ? 'officer-dashboard'
      : 'citizen-dashboard';
    setCurrentView(pendingTargetView || defaultRoleView);
  };

  // Logout Handler
  const handleLogout = async () => {
    try {
      await authService.logout();
      setUser(null);
      setIsAuthenticated(false);
      setUserRole('citizen');
      setComplaints([]);
      setOfficers([]);
      setNotifications([]);
      setIsNotificationsOpen(false);
      setNotificationError(null);
      setSelectedComplaint(null);
      setAccessError(null);
      setCurrentView('landing');
    } catch (err) {
      setAccessError(formatFirestoreErrorMessage(err, 'Failed to sign out cleanly. Please retry.'));
    }
  };

  // Protected navigation handler
  const handleProtectedNavigate = (
    view:
      | 'landing'
      | 'citizen-dashboard'
      | 'my-complaints'
      | 'report'
      | 'admin-dashboard'
      | 'officer-dashboard'
      | 'auth'
      | 'contact'
  ) => {
    if (view === 'landing' || view === 'auth' || view === 'contact') {
      setAccessError(null);
      setCurrentView(view);
      return;
    }

    if (!isAuthenticated || !user) {
      setPendingTargetView(
        view === 'admin-dashboard'
          ? 'admin-dashboard'
          : view === 'officer-dashboard'
          ? 'officer-dashboard'
          : view === 'my-complaints'
          ? 'my-complaints'
          : 'citizen-dashboard'
      );
      setCurrentView('auth');
      return;
    }

    if (view === 'admin-dashboard' && user.role !== 'admin') {
      setUserRole(user.role);
      setAccessError('Access denied: Only verified GHMC administrators can access the Admin Console.');
      setCurrentView(user.role === 'officer' ? 'officer-dashboard' : 'citizen-dashboard');
      return;
    }

    if (view === 'officer-dashboard' && user.role !== 'officer' && user.role !== 'admin') {
      setUserRole('citizen');
      setAccessError('Access denied: Field Officer Portal is restricted to verified municipal field officers.');
      setCurrentView('citizen-dashboard');
      return;
    }

    setAccessError(null);
    setCurrentView(view);
  };

  // Role View Switcher (Strictly restricted to verified administrators)
  const handleSwitchRole = (newRole: UserRole) => {
    if (!isAuthenticated || !user) {
      setPendingTargetView(
        newRole === 'admin'
          ? 'admin-dashboard'
          : newRole === 'officer'
          ? 'officer-dashboard'
          : 'citizen-dashboard'
      );
      setCurrentView('auth');
      return;
    }

    if (newRole === 'admin' && user.role !== 'admin') {
      setUserRole(user.role);
      setAccessError('Access denied: Municipal Admin mode is restricted to verified administrators.');
      return;
    }

    setAccessError(null);
    setUserRole(newRole);
    setCurrentView(
      newRole === 'admin'
        ? 'admin-dashboard'
        : newRole === 'officer'
        ? 'officer-dashboard'
        : 'citizen-dashboard'
    );
  };

  const handleOpenReportModal = () => {
    if (!isAuthenticated || !user) {
      setPendingTargetView('citizen-dashboard');
      setCurrentView('auth');
      return;
    }
    setIsReportModalOpen(true);
  };

  // Quick Status change from Admin Table (Verified Admin Only)
  const handleQuickStatusChange = async (id: string, status: ComplaintStatus) => {
    if (!isVerifiedAdmin || !user) {
      setAccessError('Permission denied: Only verified administrators can update complaint status.');
      return;
    }
    try {
      const updated = await api.updateComplaintStatus(
        id,
        status,
        `Status changed to ${status} via Admin Table`,
        user.name
      );
      setComplaints((prev) => prev.map((c) => (c.id === id ? updated : c)));
      if (selectedComplaint && selectedComplaint.id === id) {
        setSelectedComplaint(updated);
      }
    } catch (err: any) {
      setAccessError(formatFirestoreErrorMessage(err, 'Failed to update complaint status.'));
    }
  };

  // Status change from Detail Modal (Verified Admin Only)
  const handleDetailStatusUpdate = async (
    id: string,
    newStatus: ComplaintStatus,
    notes?: string,
    assignedOfficer?: AssignedOfficerInfo
  ) => {
    if (!isVerifiedAdmin || !user) {
      const errMsg = 'Permission denied: Only verified administrators can modify official complaint status.';
      setAccessError(errMsg);
      throw new Error(errMsg);
    }
    try {
      const updated = await api.updateComplaintStatus(
        id,
        newStatus,
        notes,
        user.name,
        assignedOfficer
      );
      setComplaints((prev) => prev.map((c) => (c.id === id ? updated : c)));
      setSelectedComplaint(updated);
    } catch (err: any) {
      const cleanMsg = formatFirestoreErrorMessage(err, 'Failed to save status update to Cloud Firestore.');
      setAccessError(cleanMsg);
      throw new Error(cleanMsg);
    }
  };

  // Work Order Status Update from Verified Field Officer Portal
  const handleOfficerWorkStatusUpdate = async (
    complaintId: string,
    status: 'Assigned' | 'In Progress' | 'Resolved',
    notes: string,
    completionPhotoFile?: File | null
  ): Promise<Complaint> => {
    if (!isAuthenticated || !user || (user.role !== 'officer' && user.role !== 'admin')) {
      const errMsg = 'Permission denied: Only verified assigned field officers can update work order progress.';
      setAccessError(errMsg);
      throw new Error(errMsg);
    }
    try {
      const updated = await api.updateOfficerWorkStatus(
        complaintId,
        status,
        notes,
        completionPhotoFile,
        user
      );
      setComplaints((prev) => prev.map((c) => (c.id === complaintId ? updated : c)));
      if (selectedComplaint && selectedComplaint.id === complaintId) {
        setSelectedComplaint(updated);
      }
      return updated;
    } catch (err: any) {
      const cleanMsg = formatFirestoreErrorMessage(err, 'Failed to update work order status.');
      setAccessError(cleanMsg);
      throw new Error(cleanMsg);
    }
  };

  const handlePriorityOverride = async (
    id: string,
    newPriority: PriorityLevel,
    reason: string
  ) => {
    if (!isVerifiedAdmin || !user) {
      const errMsg = 'Permission denied: Only verified administrators can override complaint priority.';
      setAccessError(errMsg);
      throw new Error(errMsg);
    }
    try {
      const updated = await api.overrideComplaintPriority(
        id,
        newPriority,
        reason,
        { name: user.name, email: user.email }
      );
      setComplaints((prev) => prev.map((c) => (c.id === id ? updated : c)));
      setSelectedComplaint(updated);
    } catch (err: any) {
      const cleanMsg = formatFirestoreErrorMessage(err, 'Failed to override priority in Cloud Firestore.');
      setAccessError(cleanMsg);
      throw new Error(cleanMsg);
    }
  };

  const handleComplaintSubmitted = (newComplaint: Complaint) => {
    setComplaints((prev) => (prev.some((c) => c.id === newComplaint.id) ? prev : [newComplaint, ...prev]));
  };

  const handleSelectNotification = async (notification: AppNotification) => {
    setIsNotificationsOpen(false);

    if (!notification.read) {
      setIsUpdatingNotifications(true);
      try {
        await api.markNotificationAsRead(notification.id);
        setNotifications((prev) =>
          prev.map((n) => (n.id === notification.id ? { ...n, read: true } : n))
        );
      } catch (err) {
        const msg = formatFirestoreErrorMessage(err, 'Failed to update notification read status.');
        setNotificationError(msg);
        setAccessError(msg);
      } finally {
        setIsUpdatingNotifications(false);
      }
    }

    const existingMatch = complaints.find((c) => c.id === notification.complaintId);
    if (existingMatch) {
      setSelectedComplaint(existingMatch);
      return;
    }

    try {
      const fetched = await api.getComplaintById(notification.complaintId);
      setSelectedComplaint(fetched);
    } catch (err) {
      setAccessError(
        formatFirestoreErrorMessage(
          err,
          `Unable to load complaint ${notification.complaintId} from Cloud Firestore.`
        )
      );
    }
  };

  const handleMarkAllNotificationsRead = async () => {
    const unreadIds = notifications.filter((n) => !n.read).map((n) => n.id);
    if (unreadIds.length === 0) return;

    setIsUpdatingNotifications(true);
    setNotificationError(null);
    try {
      await api.markAllNotificationsAsRead(unreadIds);
      setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    } catch (err) {
      const msg = formatFirestoreErrorMessage(err, 'Failed to mark notifications as read.');
      setNotificationError(msg);
      setAccessError(msg);
    } finally {
      setIsUpdatingNotifications(false);
    }
  };

  // Check if current view is a protected dashboard view and user is not authenticated
  const isProtectedView =
    currentView === 'citizen-dashboard' ||
    currentView === 'my-complaints' ||
    currentView === 'admin-dashboard' ||
    currentView === 'officer-dashboard' ||
    currentView === 'auth';

  const shouldShowAuthGate = !isAuthenticated && isProtectedView;

  return (
    <div className="min-h-screen flex flex-col bg-slate-950 text-slate-100 font-sans selection:bg-teal-500/20 selection:text-teal-200">
      {/* Top Navigation Bar */}
      <Navbar
        currentView={currentView}
        onNavigate={handleProtectedNavigate}
        userRole={isVerifiedAdmin ? userRole : isVerifiedOfficer ? 'officer' : 'citizen'}
        onSwitchRole={handleSwitchRole}
        onOpenReportModal={handleOpenReportModal}
        onOpenAssistantModal={() => setIsAssistantModalOpen(true)}
        language={language}
        onChangeLanguage={(lang) => setLanguage(lang)}
        user={user}
        isAuthenticated={isAuthenticated}
        onLogout={handleLogout}
        onOpenAuth={() => setCurrentView('auth')}
        notifications={notifications}
        isNotificationsOpen={isNotificationsOpen}
        onToggleNotifications={() => setIsNotificationsOpen((prev) => !prev)}
        onCloseNotifications={() => setIsNotificationsOpen(false)}
        notificationError={notificationError}
        onDismissNotificationError={() => setNotificationError(null)}
        isUpdatingNotifications={isUpdatingNotifications}
        onSelectNotification={handleSelectNotification}
        onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
      />

      {/* Main Content Area */}
      <main className="flex-1 mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8 py-6">
        {accessError && (
          <div className="mb-5 flex items-center justify-between gap-3 rounded-xl border border-red-500/40 bg-red-950/40 px-4 py-3 text-xs text-red-200">
            <div className="flex items-center gap-2.5">
              <ShieldAlert className="h-4 w-4 text-red-400 shrink-0" />
              <span>{accessError}</span>
            </div>
            <button
              onClick={() => setAccessError(null)}
              className="rounded p-1 text-red-300 hover:bg-red-900/40 hover:text-white transition-colors"
              aria-label="Dismiss notice"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* GOOGLE AUTH GATE (Protects Dashboard so only signed-in users can access) */}
        {shouldShowAuthGate ? (
          isAuthReady ? (
            <GoogleAuthPage
              onLoginSuccess={handleLoginSuccess}
              targetViewName={
                currentView === 'admin-dashboard'
                  ? 'Admin Console'
                  : currentView === 'officer-dashboard'
                  ? 'Field Officer Portal'
                  : 'Civic Grievance Dashboard'
              }
            />
          ) : (
            <div className="flex items-center justify-center py-24 text-xs text-slate-400">
              Verifying Firebase authentication session...
            </div>
          )
        ) : (
          <>
            {/* LANDING PAGE */}
            {currentView === 'landing' && (
              <LandingPage
                onOpenReportModal={handleOpenReportModal}
                onNavigateToCitizen={() => handleProtectedNavigate('citizen-dashboard')}
                onNavigateToAdmin={() => handleProtectedNavigate('admin-dashboard')}
              />
            )}

            {/* CITIZEN DASHBOARD (Protected, Real-Time Firestore) */}
            {currentView === 'citizen-dashboard' && user && (
              <CitizenDashboard
                complaints={complaints}
                user={user}
                isLoading={isLoading}
                onOpenReportModal={handleOpenReportModal}
                onOpenAssistantModal={() => setIsAssistantModalOpen(true)}
                onSelectComplaint={(c) => setSelectedComplaint(c)}
                onViewAllComplaints={() => handleProtectedNavigate('my-complaints')}
              />
            )}

            {/* MY COMPLAINTS / TRACKING (Protected, Real-Time Firestore) */}
            {currentView === 'my-complaints' && user && (
              <MyComplaints
                complaints={complaints}
                isLoading={isLoading}
                onSelectComplaint={(c) => setSelectedComplaint(c)}
                onOpenReportModal={handleOpenReportModal}
              />
            )}

            {/* ADMIN DASHBOARD (Strictly Protected for Verified Admins Only) */}
            {currentView === 'admin-dashboard' && (
              isVerifiedAdmin && user ? (
                <AdminDashboard
                  complaints={complaints}
                  currentUser={user}
                  officers={officers}
                  onOfficersChanged={setOfficers}
                  onSelectComplaint={(c) => setSelectedComplaint(c)}
                  onQuickStatusChange={handleQuickStatusChange}
                  onOpenReportModal={handleOpenReportModal}
                />
              ) : (
                <div className="mx-auto max-w-lg rounded-2xl border border-red-500/30 bg-slate-900/90 p-8 text-center space-y-4 my-12">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-red-500/10 text-red-400 border border-red-500/30">
                    <ShieldAlert className="h-6 w-6" />
                  </div>
                  <h2 className="text-lg font-bold text-white">Administrator Verification Required</h2>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Access to the GHMC Municipal Admin Console is strictly restricted to accounts registered in the verified Firestore authority registry.
                  </p>
                  <button
                    onClick={() => handleProtectedNavigate('citizen-dashboard')}
                    className="rounded-lg bg-teal-500 px-5 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400 transition-colors"
                  >
                    Return to Citizen Portal
                  </button>
                </div>
              )
            )}

            {/* FIELD OFFICER PORTAL (Strictly Protected for Verified Field Officers / Admins) */}
            {currentView === 'officer-dashboard' && (
              (isVerifiedOfficer || isVerifiedAdmin) && user ? (
                <OfficerPortal
                  user={user}
                  complaints={complaints}
                  isLoading={isLoading}
                  onUpdateWorkStatus={handleOfficerWorkStatusUpdate}
                  onSelectComplaint={(c) => setSelectedComplaint(c)}
                />
              ) : (
                <div className="mx-auto max-w-lg rounded-2xl border border-red-500/30 bg-slate-900/90 p-8 text-center space-y-4 my-12">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-red-500/10 text-red-400 border border-red-500/30">
                    <ShieldAlert className="h-6 w-6" />
                  </div>
                  <h2 className="text-lg font-bold text-white">Active Field Officer Verification Required</h2>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Access to the Municipal Field Officer Work Order Portal is strictly restricted to verified active field officers registered in the Firestore staff directory.
                  </p>
                  <button
                    onClick={() => handleProtectedNavigate('citizen-dashboard')}
                    className="rounded-lg bg-teal-500 px-5 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400 transition-colors"
                  >
                    Return to Citizen Portal
                  </button>
                </div>
              )
            )}

            {/* CONTACT & FEEDBACK PAGE (Publicly accessible) */}
            {currentView === 'contact' && (
              <ContactPage
                onNavigateToReport={handleOpenReportModal}
                onNavigateToHome={() => setCurrentView('landing')}
              />
            )}
          </>
        )}
      </main>

      {/* Report Civic Issue Modal */}
      <ReportIssueModal
        isOpen={isReportModalOpen && isAuthenticated && Boolean(user)}
        onClose={() => setIsReportModalOpen(false)}
        onComplaintSubmitted={handleComplaintSubmitted}
        onViewMyComplaints={() => handleProtectedNavigate('my-complaints')}
        citizenName={user?.name || ''}
        citizenEmail={user?.email || ''}
        currentUser={user}
        existingComplaints={complaints}
      />

      {/* Multilingual AI Assistant Modal */}
      <MultilingualAssistantModal
        isOpen={isAssistantModalOpen}
        onClose={() => setIsAssistantModalOpen(false)}
        language={language}
        onChangeLanguage={(lang) => setLanguage(lang)}
      />

      {/* Detailed Complaint Audit Modal */}
      <ComplaintDetailModal
        complaint={selectedComplaint}
        onClose={() => setSelectedComplaint(null)}
        onUpdateStatus={handleDetailStatusUpdate}
        onOverridePriority={handlePriorityOverride}
        isAdmin={isVerifiedAdmin}
        officers={officers}
      />

      {/* Footer */}
      <footer className="border-t border-slate-900 bg-slate-950 py-8 text-xs text-slate-500">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 flex flex-col md:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded bg-teal-500/10 text-teal-400">
              <Eye className="h-3.5 w-3.5" />
            </div>
            <span className="font-semibold text-slate-300">UrbanEye AI</span>
            <span className="text-slate-600">·</span>
            <span>See. Detect. Report. Resolve.</span>
          </div>

          <div className="flex flex-wrap items-center gap-6 text-slate-400 text-[11px]">
            <span>Greater Hyderabad Municipal Corporation (GHMC)</span>
            <span>HMWS&SB Water Board: 155313</span>
            <span>TSSPDCL Electricity: 1912</span>
            <span>GHMC Helpline: 040-21111111</span>
            <button
              onClick={() => handleProtectedNavigate('contact')}
              className="text-teal-400 hover:text-teal-300 font-medium underline underline-offset-2 transition-colors cursor-pointer"
            >
              Contact & Feedback Desk
            </button>
          </div>

          <div className="text-[11px] text-slate-600">
            Civic Technology Platform for Hyderabad, Telangana
          </div>
        </div>
      </footer>

      {/* Privacy & Cookie Consent Banner */}
      <PrivacyConsentBanner />
    </div>
  );
}
