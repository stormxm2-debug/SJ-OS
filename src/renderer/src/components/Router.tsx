import { useNavigation } from '@renderer/navigation/NavigationContext'
import { useSession } from '@renderer/navigation/SessionContext'
import { canAccessRoute } from '@renderer/navigation/roleAccess'
import AccessDenied from './layout/AccessDenied'
import StaffMvpDashboard from './home/StaffMvpDashboard'
import SupabaseCustomerManager from './customer/SupabaseCustomerManager'
import SupabaseConsultationManager from './consultation/SupabaseConsultationManager'
import SupabaseScheduleManager from './schedule/SupabaseScheduleManager'
import SupabaseAttendanceManager from './attendance/SupabaseAttendanceManager'
import CommandCenterPage from '@renderer/pages/CommandCenterPage'
import BoardMeetingPage from '@renderer/pages/BoardMeetingPage'
import TodayFocus from '@renderer/components/home/TodayFocus'
import AiRoomPage from '@renderer/pages/AiRoomPage'
import CompanyBoardPage from '@renderer/pages/CompanyBoardPage'
import DevRequestsPage from '@renderer/pages/DevRequestsPage'
import StaffHomePage from '@renderer/pages/StaffHomePage'
import QuickActionsPage from '@renderer/pages/QuickActionsPage'
import NotificationSettingsPage from '@renderer/pages/NotificationSettingsPage'
import PolicyCoverPage from '@renderer/pages/PolicyCoverPage'
import NoticePage from '@renderer/pages/NoticePage'
import Dashboard from './dashboard/Dashboard'
import WorkersPage from '@renderer/pages/WorkersPage'
import WorkerDetailPage from '@renderer/pages/WorkerDetailPage'
import SalesActivityWorkspacePage from '@renderer/pages/SalesActivityWorkspacePage'
import PerformancePage from '@renderer/pages/PerformancePage'
import PerformanceCoachingPage from '@renderer/pages/PerformanceCoachingPage'
import SalaryCalculatorPage from '@renderer/pages/SalaryCalculatorPage'
import FcOsPage from '@renderer/pages/FcOsPage'
import InsuranceAnalysisPage from '@renderer/pages/InsuranceAnalysisPage'
import CoverageAnalysisPage from '@renderer/pages/CoverageAnalysisPage'
import BeforeAfterCoveragePage from '@renderer/pages/BeforeAfterCoveragePage'
import HospitalCoveragePage from '@renderer/pages/HospitalCoveragePage'
import ComboDesignPage from '@renderer/pages/ComboDesignPage'
import InsuranceClaimAssistantPage from '@renderer/pages/InsuranceClaimAssistantPage'
import ExemptionsPage from '@renderer/pages/ExemptionsPage'
import InsuranceWikiPage from '@renderer/pages/InsuranceWikiPage'
import UnderwritingGuidePage from '@renderer/pages/UnderwritingGuidePage'
import PreUnderwritingPage from '@renderer/pages/PreUnderwritingPage'
import ExceptionDiseasePage from '@renderer/pages/ExceptionDiseasePage'
import ManagerContactsPage from '@renderer/pages/ManagerContactsPage'
import ManagerContactsExcelPage from '@renderer/pages/ManagerContactsExcelPage'
import LeadDistributionPage from '@renderer/pages/LeadDistributionPage'
import LeadSheetsPage from '@renderer/pages/LeadSheetsPage'
import ReferralEnginePage from '@renderer/pages/ReferralEnginePage'
import TodayContactsPage from '@renderer/pages/TodayContactsPage'
import PlanRequestPage from '@renderer/pages/PlanRequestPage'
import SalesRecruitingListPage from '@renderer/pages/SalesRecruitingListPage'
import ObjectionRpPage from '@renderer/pages/ObjectionRpPage'
import AiCallPage from '@renderer/pages/AiCallPage'
import SharedFilesPage from '@renderer/pages/SharedFilesPage'
import A4PrintPage from '@renderer/pages/A4PrintPage'
import PolicyVaultPage from '@renderer/pages/PolicyVaultPage'
import ReferralBoardPage from '@renderer/pages/ReferralBoardPage'
import MemoPage from '@renderer/pages/MemoPage'
import ContentBoardPage from '@renderer/pages/ContentBoardPage'
import AiTeamGuidePage from '@renderer/pages/AiTeamGuidePage'
import AppInstallPage from '@renderer/pages/AppInstallPage'
import UniversalAppBuilderPage from '@renderer/pages/UniversalAppBuilderPage'
import DeveloperPromptCenterPage from '@renderer/pages/DeveloperPromptCenterPage'
import AutopilotPage from '@renderer/pages/AutopilotPage'
import CtoRoomPage from '@renderer/pages/CtoRoomPage'
import QaCenterPage from '@renderer/pages/QaCenterPage'
import ReleaseCenterPage from '@renderer/pages/ReleaseCenterPage'
import DevOpsCenterPage from '@renderer/pages/DevOpsCenterPage'
import DevelopmentOsPage from '@renderer/pages/DevelopmentOsPage'
import PmPlannerPage from '@renderer/pages/PmPlannerPage'
import ProductBacklogPage from '@renderer/pages/ProductBacklogPage'
import ProjectManagerPage from '@renderer/pages/ProjectManagerPage'
import ApprovalCenterPage from '@renderer/pages/ApprovalCenterPage'
import StaffAdminPage from '@renderer/pages/StaffAdminPage'
import AnnouncementAdminPage from '@renderer/pages/AnnouncementAdminPage'
import RegistrationAdminPage from '@renderer/pages/RegistrationAdminPage'
import ConfigStatusPage from '@renderer/pages/ConfigStatusPage'
import SmsUsagePage from '@renderer/pages/SmsUsagePage'
import CardCheckLeadsPage from '@renderer/pages/CardCheckLeadsPage'
import OtpRelayPage from '@renderer/pages/OtpRelayPage'
import BackOfficeDeskPage from '@renderer/pages/BackOfficeDeskPage'
import StaffOverviewPage from '@renderer/pages/StaffOverviewPage'
import StaffTablePage from '@renderer/pages/StaffTablePage'
import FamilyBirthdayAdminPage from '@renderer/pages/FamilyBirthdayAdminPage'
import SharedSchedulePage from '@renderer/pages/SharedSchedulePage'
import BirthdayPage from '@renderer/pages/BirthdayPage'
import StatsReportPage from '@renderer/pages/StatsReportPage'
import ContentStudioPage from '@renderer/pages/ContentStudioPage'
import FcQuickToolsPage from '@renderer/pages/FcQuickToolsPage'
import ClaimFormPage from '@renderer/pages/ClaimFormPage'
import TrainingStudioPage from '@renderer/pages/TrainingStudioPage'
import KnowledgeBriefingPage from '@renderer/pages/KnowledgeBriefingPage'
import FamilyCaregiverPage from '@renderer/pages/FamilyCaregiverPage'
import HealthRecordPage from '@renderer/pages/HealthRecordPage'
import CustomerRequestHubPage from '@renderer/pages/CustomerRequestHubPage'
import RemoteRunnerSettingsPage from '@renderer/pages/RemoteRunnerSettingsPage'
import ClaimFinderPage from '@renderer/pages/ClaimFinderPage'
import SecurityCenterPage from '@renderer/pages/SecurityCenterPage'
import SjMarketingPage from '@renderer/pages/SjMarketingPage'

/** Renders the active view chosen by the navigation state. */
export default function Router(): JSX.Element {
  const { route } = useNavigation()
  const { session } = useSession()

  // Friendly role guard: non-admin roles reaching an admin/team-only route get an
  // access-denied card instead of a crash or blank screen. Owner/admin see all.
  if (!canAccessRoute(session.role, route.name)) {
    return <AccessDenied />
  }

  switch (route.name) {
    case 'assistant':
      return <CommandCenterPage />
    case 'board-meeting':
      return <BoardMeetingPage />
    case 'ai-room':
      return <AiRoomPage />
    case 'company-board':
      return <CompanyBoardPage />
    case 'dev-requests':
      return <DevRequestsPage />
    case 'staff-home':
      return (
        <div className="space-y-6">
          {/* 오늘 한눈에 — 일정·할 일·이번 달 매출을 한 곳에 (예전 '내 하루'·생일·소개 카드를 여기로 합침) */}
          {/* AI 비서 칸은 인사 문장 바로 아래 맨 위에 — 홈의 중심 */}
          <TodayFocus afterHeadline={<CommandCenterPage compact />} />
          <StaffMvpDashboard showAssistant={false} />
          <StaffHomePage />
        </div>
      )
    case 'attendance':
      return <SupabaseAttendanceManager />
    case 'notice':
      return <NoticePage />
    case 'dashboard':
      return <Dashboard />
    case 'fcos':
      return <FcOsPage />
    case 'customer':
      return <SupabaseCustomerManager />
    case 'birthdays':
      return <BirthdayPage />
    case 'stats-report':
      return <StatsReportPage />
    case 'content-studio':
      return <ContentStudioPage />
    case 'training-studio':
      return <TrainingStudioPage />
    case 'knowledge':
      return <KnowledgeBriefingPage />
    case 'family-caregiver':
      return <FamilyCaregiverPage />
    case 'health-record':
      return <HealthRecordPage />
    case 'request-hub':
      return <CustomerRequestHubPage />
    case 'fc-tools':
      return <FcQuickToolsPage />
    case 'claim-finder':
      return <ClaimFinderPage />
    case 'security-center':
      return <SecurityCenterPage />
    case 'sales-activity':
      return <SalesActivityWorkspacePage />
    case 'schedule':
      return <SupabaseScheduleManager />
    case 'shared-schedule':
      return <SharedSchedulePage />
    case 'performance':
      return <PerformancePage />
    case 'perf-coaching':
      return <PerformanceCoachingPage />
    case 'salary':
      return <SalaryCalculatorPage />
    case 'consultation':
      return <SupabaseConsultationManager />
    case 'manager-contacts':
      return <ManagerContactsExcelPage />
    case 'insurance-analysis':
      return <InsuranceAnalysisPage />
    case 'coverage-analysis':
      return <CoverageAnalysisPage />
    case 'coverage-before-after':
      return <BeforeAfterCoveragePage />
    case 'hospital-coverage':
      return <HospitalCoveragePage />
    case 'combo-design':
      return <ComboDesignPage />
    case 'claim-assistant':
      return <InsuranceClaimAssistantPage />
    case 'claim-form':
      return <ClaimFormPage />
    case 'exemptions':
      return <ExemptionsPage />
    case 'wiki':
      return <InsuranceWikiPage />
    case 'underwriting':
      return <UnderwritingGuidePage />
    case 'pre-underwriting':
      return <PreUnderwritingPage />
    case 'disease-exceptions':
      return <ExceptionDiseasePage />
    case 'leads':
      return <LeadDistributionPage />
    case 'lead-sheets':
      return <LeadSheetsPage />
    case 'referrals':
      return <ReferralEnginePage />
    case 'today-contacts':
      return <TodayContactsPage />
    case 'plan-request':
      return <PlanRequestPage />
    case 'sales-recruiting':
      return <SalesRecruitingListPage />
    case 'objection-rp':
      return <ObjectionRpPage />
    case 'ai-call':
      return <AiCallPage />
    case 'contacts':
      return <ManagerContactsPage />
    case 'files':
      return <SharedFilesPage />
    case 'a4-print':
      return <A4PrintPage />
    case 'policy-vault':
      return <PolicyVaultPage />
    case 'referral-board':
      return <ReferralBoardPage />
    case 'memo':
      return <MemoPage />
    case 'content-board':
      return <ContentBoardPage />
    case 'ai-team-guide':
      return <AiTeamGuidePage />
    case 'app-install':
      return <AppInstallPage />
    case 'app-builder':
      return <UniversalAppBuilderPage />
    case 'devprompt':
      return <DeveloperPromptCenterPage />
    case 'cto':
      return <CtoRoomPage />
    case 'qa':
      return <QaCenterPage />
    case 'release':
      return <ReleaseCenterPage />
    case 'devops':
      return <DevOpsCenterPage />
    case 'autopilot':
      return <AutopilotPage />
    case 'devos':
      return <DevelopmentOsPage />
    case 'pm':
      return <PmPlannerPage />
    case 'backlog':
      return <ProductBacklogPage />
    case 'workers':
      return <WorkersPage />
    case 'worker':
      return <WorkerDetailPage workerId={route.workerId} tab={route.tab} />
    case 'projects':
      return <ProjectManagerPage />
    case 'approvals':
      return <ApprovalCenterPage />
    case 'sj-marketing':
      return <SjMarketingPage />
    case 'staff-login':
    case 'staff-manage':
    case 'staff-team':
      // 계정·팀 관리 (아이디·활동 / 팀·역할 전환) — 메뉴 정리 3단계
      return <StaffAdminPage />
    case 'announcements':
      return <AnnouncementAdminPage />
    case 'registration-admin':
      return <RegistrationAdminPage />
    case 'config-status':
      return <ConfigStatusPage />
    case 'sms-usage':
      return <SmsUsagePage />
    case 'card-check-leads':
      return <CardCheckLeadsPage />
    case 'otp-relay':
      return <OtpRelayPage />
    case 'backoffice-desk':
      return <BackOfficeDeskPage />
    case 'quick-actions':
      return <QuickActionsPage />
    case 'notification-settings':
      return <NotificationSettingsPage />
    case 'policy-cover':
      return <PolicyCoverPage />
    case 'staff-overview':
      return <StaffOverviewPage />
    case 'staff-table':
      return <StaffTablePage />
    case 'family-birthdays':
      return <FamilyBirthdayAdminPage />
    case 'remote-runner':
      return <RemoteRunnerSettingsPage />
    default:
      return <Dashboard />
  }
}
