'use client';

import { useEffect, useState } from 'react';
import TrainingCourseChecker from '@/app/components/TrainingCourseChecker';
import { hasPermission } from '@/lib/permissions';
import { useCurrentUserProfile } from '@/lib/useCurrentUserProfile';

export default function TrainingCourseCheckerPage() {
  const [isDark, setIsDark] = useState(true);
  const { profile, loading } = useCurrentUserProfile();
  const canView = hasPermission(profile?.role_tier || null, 'COURSE_BREAKDOWN', 'canView');

  useEffect(() => {
    checkTheme();
  }, []);

  useEffect(() => {
    const handleThemeChange = (event: Event) => {
      const customEvent = event as CustomEvent<{ isDark?: boolean }>;
      if (typeof customEvent.detail?.isDark === 'boolean') setIsDark(customEvent.detail.isDark);
    };

    window.addEventListener('themeChange', handleThemeChange);
    return () => window.removeEventListener('themeChange', handleThemeChange);
  }, []);

  const checkTheme = (): void => {
    if (typeof window !== 'undefined') {
      const isDarkMode = document.documentElement.classList.contains('dark');
      setIsDark(isDarkMode);
    }
  };

  if (loading) {
    return <main className="min-h-screen bg-slate-50 p-8 text-center text-slate-500 dark:bg-slate-950">Loading…</main>;
  }
  if (!canView) {
    return (
      <main className="min-h-screen bg-slate-50 p-8 dark:bg-slate-950">
        <div className="mx-auto max-w-xl rounded-3xl border border-red-200 bg-red-50 p-6 font-bold text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
          Course Breakdown is for admins and schedulers only.
        </div>
      </main>
    );
  }

  return (
    <div className="min-h-screen transition-colors duration-500">
      <TrainingCourseChecker isDark={isDark} />
    </div>
  );
}
