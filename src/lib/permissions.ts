export const PERMISSIONS = {
  ROSTER: {
    canView: ['manager', 'scheduler', 'admin'],
    canEdit: ['scheduler', 'admin'],
    canExport: ['manager', 'scheduler', 'admin'],
  },
  BOOKINGS: {
    canView: ['scheduler', 'admin', 'staff', 'manager'],
    canCreate: ['scheduler', 'admin', 'manager'],
    canDelete: ['scheduler', 'admin'],
  },
  ATTENDANCE: {
    canMark: ['scheduler', 'admin'],
  },
  // Attendance Board (/apps/attendance-board): who's here today on every session.
  // Managers view only (their own staff); marking uses ATTENDANCE.canMark.
  ATTENDANCE_BOARD: {
    canView: ['manager', 'scheduler', 'admin'],
  },
  ADMIN_DASHBOARD: {
    canView: ['admin', 'scheduler'],
    canEdit: ['admin'],
    canDelete: ['admin'],
  },
  COURSE_SCHEDULING: {
    canView: ['admin', 'scheduler', 'manager'],
    canCreate: ['admin', 'scheduler'],
    canEdit: ['admin'],
    canDelete: ['admin'],
  },
  /** Intelligence Hub (/analytics). */
  INTELLIGENCE_HUB: {
    canView: ['admin', 'scheduler'],
  },
  /** Course Breakdown / TNA (/apps/training-course-checker), on the Reports page. */
  COURSE_BREAKDOWN: {
    canView: ['admin', 'scheduler'],
  },
  FEEDBACK_RESULTS: {
    canView: ['admin', 'scheduler'],
    canDelete: ['admin'],
  },
  COMPLIANCE_REPORT: {
    canView: ['admin', 'scheduler', 'manager'],
    canSnapshot: ['admin'],
  },
  QUALIFICATIONS: {
    canView: ['admin', 'scheduler', 'manager'],
    canCreate: ['admin', 'scheduler', 'manager'],
    canEdit: ['admin', 'scheduler', 'manager'],
  },
  STAFF_MANAGEMENT: {
    canView: ['admin'],
    canCreate: ['admin'],
    canEdit: ['admin'],
    canDelete: ['admin'],
  },
  PROFILE: {
    canView: ['staff', 'manager', 'scheduler', 'admin'],
    canEditOwn: ['staff', 'manager', 'scheduler', 'admin'],
    canChangePassword: ['staff', 'manager', 'scheduler', 'admin'],
  },
} as const;

export function hasPermission(userRole: string | null, permission: keyof typeof PERMISSIONS, action: string): boolean {
  if (!userRole) return false;
  
  const normalizedRole = userRole.trim().toLowerCase();
  const perm = PERMISSIONS[permission];
  const actionKey = action as keyof typeof perm;
  
  if (!perm[actionKey]) return false;
  
  return (perm[actionKey] as string[]).includes(normalizedRole);
}
