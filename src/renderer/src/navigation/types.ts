export type WorkerTab = 'profile' | 'memory' | 'chat'

/** The set of top-level views the CEO can navigate between. */
export type View =
  | { name: 'assistant' }
  | { name: 'board-meeting' }
  | { name: 'dev-requests' }
  | { name: 'staff-home' }
  | { name: 'attendance' }
  | { name: 'notice' }
  | { name: 'dashboard' }
  | { name: 'fcos' }
  | { name: 'customer' }
  | { name: 'birthdays' }
  | { name: 'stats-report' }
  | { name: 'content-studio' }
  | { name: 'training-studio' }
  | { name: 'knowledge' }
  | { name: 'family-caregiver' }
  | { name: 'health-record' }
  | { name: 'claim-finder' }
  | { name: 'security-center' }
  | { name: 'sales-activity' }
  | { name: 'schedule' }
  | { name: 'shared-schedule' }
  | { name: 'performance' }
  | { name: 'perf-coaching' }
  | { name: 'salary' }
  | { name: 'consultation' }
  | { name: 'manager-contacts' }
  | { name: 'insurance-analysis' }
  | { name: 'coverage-analysis' }
  | { name: 'coverage-before-after' }
  | { name: 'hospital-coverage' }
  | { name: 'claim-assistant' }
  | { name: 'exemptions' }
  | { name: 'wiki' }
  | { name: 'underwriting'; q?: string }
  | { name: 'pre-underwriting' }
  | { name: 'disease-exceptions'; q?: string }
  | { name: 'contacts' }
  | { name: 'leads' }
  | { name: 'lead-sheets' }
  | { name: 'referrals' }
  | { name: 'today-contacts' }
  | { name: 'plan-request' }
  | { name: 'sales-recruiting' }
  | { name: 'objection-rp' }
  | { name: 'files' }
  | { name: 'a4-print' }
  | { name: 'policy-vault' }
  | { name: 'referral-board' }
  | { name: 'memo' }
  | { name: 'content-board' }
  | { name: 'ai-team-guide' }
  | { name: 'app-install' }
  | { name: 'app-builder' }
  | { name: 'devprompt' }
  | { name: 'cto' }
  | { name: 'qa' }
  | { name: 'release' }
  | { name: 'devops' }
  | { name: 'autopilot' }
  | { name: 'devos' }
  | { name: 'pm' }
  | { name: 'backlog' }
  | { name: 'workers' }
  | { name: 'worker'; workerId: string; tab: WorkerTab }
  | { name: 'projects' }
  | { name: 'approvals' }
  | { name: 'staff-login' }
  | { name: 'staff-manage' }
  | { name: 'staff-team' }
  | { name: 'announcements' }
  | { name: 'registration-admin' }
  | { name: 'backoffice-desk' }
  | { name: 'quick-actions' }
  | { name: 'notification-settings' }
  | { name: 'policy-cover' }
  | { name: 'staff-overview' }
  | { name: 'staff-table' }
  | { name: 'family-birthdays' }
  | { name: 'sj-marketing' }
  | { name: 'remote-runner' }
  | { name: 'config-status' }
  | { name: 'otp-relay' }

export type ViewName = View['name']
