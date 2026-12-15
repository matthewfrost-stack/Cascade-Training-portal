'use client';

import { useState, useEffect } from 'react';
import { supabase } from '@/lib/supabase';
import UniformButton from './UniformButton';
import Icon from './Icon';
import { canonicalCourseName } from '@/lib/compliance';

// A Training Matrix column a calendar course can count for.
interface MatrixCourse {
  id: string;
  name: string;
  homes: number;
}

const WORD_RE = /[^a-z0-9]+/;
const words = (name: string) => new Set(name.toLowerCase().split(WORD_RE).filter((w) => w.length > 2));

async function authHeaders(): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

interface CourseItem {
  id: string;
  name: string;
  max_attendees: number;
}

export default function CourseManagerModal({ onClose }: { onClose: () => void }) {
  const [courses, setCourses] = useState<CourseItem[]>([]);
  const [isDark, setIsDark] = useState(true);
  const [loading, setLoading] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formData, setFormData] = useState({ name: '', max_attendees: 12 });
  // Matrix links: which Training Matrix column(s) each course counts for.
  const [links, setLinks] = useState<Record<string, string[]>>({});
  const [matrixCourses, setMatrixCourses] = useState<MatrixCourse[]>([]);
  const [linksReady, setLinksReady] = useState(true);
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  const [pickerSelection, setPickerSelection] = useState<string[]>([]);
  const [pickerSearch, setPickerSearch] = useState('');
  const [savingLinks, setSavingLinks] = useState(false);

  useEffect(() => {
    checkTheme();
    fetchCourses();
    fetchLinks();
  }, []);

  useEffect(() => {
    const handleThemeChange = (event: Event) => {
      const customEvent = event as CustomEvent<{ isDark?: boolean }>;
      if (typeof customEvent.detail?.isDark === 'boolean') setIsDark(customEvent.detail.isDark);
    };
    
    window.addEventListener('themeChange', handleThemeChange);
    return () => window.removeEventListener('themeChange', handleThemeChange);
  }, []);

  function checkTheme() {
    if (typeof window !== 'undefined') {
      const theme = localStorage.getItem('theme');
      const isDarkMode = theme === 'dark' || (!theme && window.matchMedia('(prefers-color-scheme: dark)').matches);
      setIsDark(isDarkMode);
    }
  }

  async function fetchCourses() {
    const { data } = await supabase.from('courses').select('*').order('name');
    setCourses(data || []);
  }

  async function fetchLinks() {
    try {
      const response = await fetch('/api/courses/matrix-links', { credentials: 'include', headers: await authHeaders() });
      if (!response.ok) return;
      const payload = await response.json();
      setLinks(payload.links || {});
      setMatrixCourses(payload.matrixCourses || []);
      setLinksReady(payload.ready !== false);
    } catch (error) {
      console.error('Failed to load matrix links:', error);
    }
  }

  const matrixById = new Map(matrixCourses.map((m) => [m.id, m]));

  // The matrix column a course matches by name, used when no links are set.
  const nameMatch = (courseName: string) => {
    const key = canonicalCourseName(courseName);
    return matrixCourses.find((m) => canonicalCourseName(m.name) === key) || null;
  };

  function openPicker(course: CourseItem) {
    const current = links[course.id] || [];
    const fallback = nameMatch(course.name);
    setPickerSelection(current.length > 0 ? current : fallback ? [fallback.id] : []);
    setPickerSearch('');
    setPickerFor(course.id);
  }

  async function saveLinks(courseId: string) {
    setSavingLinks(true);
    try {
      const response = await fetch('/api/courses/matrix-links', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({ courseId, trainingCourseIds: pickerSelection }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error || 'Unable to save matrix courses');
      setLinks((prev) => ({ ...prev, [courseId]: payload.trainingCourseIds || pickerSelection }));
      setPickerFor(null);
    } catch (error: unknown) {
      alert(error instanceof Error ? error.message : 'Unable to save matrix courses');
    } finally {
      setSavingLinks(false);
    }
  }

  // Picker list: ticked first, then closest names to the course, then A–Z.
  function pickerOptions(courseName: string): MatrixCourse[] {
    const target = words(courseName);
    const q = pickerSearch.trim().toLowerCase();
    const score = (m: MatrixCourse) => [...words(m.name)].filter((w) => target.has(w)).length;
    return matrixCourses
      .filter((m) => !q || m.name.toLowerCase().includes(q) || pickerSelection.includes(m.id))
      .sort((a, b) => {
        const sa = pickerSelection.includes(a.id) ? 1 : 0;
        const sb = pickerSelection.includes(b.id) ? 1 : 0;
        if (sa !== sb) return sb - sa;
        if (!q) {
          const d = score(b) - score(a);
          if (d !== 0) return d;
        }
        return a.name.localeCompare(b.name);
      });
  }

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    
    if (!formData.name.trim()) {
      alert('Course name is required');
      setLoading(false);
      return;
    }

    if (formData.max_attendees < 1) {
      alert('Max attendance must be at least 1');
      setLoading(false);
      return;
    }

    try {
      if (editingId) {
        const { error } = await supabase.from('courses').update(formData).eq('id', editingId);
        if (error) throw error;
        setEditingId(null);
      } else {
        const { data: created, error } = await supabase.from('courses').insert([formData]).select().single();
        if (error) throw error;
        // Straight on to choosing its matrix course(s).
        if (created) openPicker(created as CourseItem);
      }
      
      setFormData({ name: '', max_attendees: 12 });
      fetchCourses();
    } catch (error: unknown) {
      alert(error instanceof Error ? error.message : 'Unable to save course');
    } finally {
      setLoading(false);
    }
  };

  const handleEdit = (course: CourseItem) => {
    setEditingId(course.id);
    setFormData({
      name: course.name,
      max_attendees: course.max_attendees
    });
  };

  const handleCancel = () => {
    setEditingId(null);
    setFormData({ name: '', max_attendees: 12 });
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this course type? This will remove all associated events and bookings.")) return;
    try {
      const { error } = await supabase.from('courses').delete().eq('id', id);
      if (error) throw error;
      fetchCourses();
    } catch (error: unknown) {
      alert(error instanceof Error ? error.message : 'Unable to delete course');
    }
  };

  const handleCancelCourse = async (courseId: string, courseName: string) => {
    if (!confirm(`Cancel "${courseName}"? This will remove all participants from all instances of this course and then delete it.`)) return;
    
    try {
      // Get all events for this course
      const { data: events } = await supabase
        .from('events')
        .select('id')
        .eq('course_id', courseId);
      
      if (events && events.length > 0) {
        const eventIds = events.map(e => e.id);
        
        // Delete all bookings for these events
        const { error: deleteBookingsError } = await supabase
          .from('bookings')
          .delete()
          .in('event_id', eventIds);
        
        if (deleteBookingsError) throw deleteBookingsError;
      }
      
      // Delete all events for this course
      const { error: deleteEventsError } = await supabase
        .from('events')
        .delete()
        .eq('course_id', courseId);
      
      if (deleteEventsError) throw deleteEventsError;
      
      // Finally delete the course
      const { error: deleteCourseError } = await supabase
        .from('courses')
        .delete()
        .eq('id', courseId);
      
      if (deleteCourseError) throw deleteCourseError;
      
      fetchCourses();
      alert(`Course "${courseName}" has been cancelled and all participants have been removed.`);
    } catch (error: unknown) {
      alert('Error cancelling course: ' + (error instanceof Error ? error.message : String(error)));
    }
  };

  function renderMatrixLine(course: CourseItem) {
    const linked = (links[course.id] || []).map((id) => matrixById.get(id)?.name).filter(Boolean) as string[];
    const fallback = linked.length === 0 ? nameMatch(course.name) : null;
    const muted = isDark ? '#94a3b8' : '#64748b';
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
        <span style={{ color: muted }} className="font-black uppercase tracking-widest text-[10px]">Matrix:</span>
        {linked.length > 0 ? (
          <span style={{ color: isDark ? '#f1f5f9' : '#1e293b' }} className="font-semibold">{linked.join(' + ')}</span>
        ) : fallback ? (
          <span style={{ color: isDark ? '#f1f5f9' : '#1e293b' }} className="font-semibold">{fallback.name} <span style={{ color: muted }} className="font-normal">(same name)</span></span>
        ) : (
          <span className="font-bold text-amber-500">⚠ Not linked to the matrix</span>
        )}
        <button
          type="button"
          onClick={() => (pickerFor === course.id ? setPickerFor(null) : openPicker(course))}
          className="rounded-lg border border-purple-500/50 px-2 py-0.5 text-[10px] font-bold text-purple-500 hover:bg-purple-500/10"
        >
          {pickerFor === course.id ? 'Close' : 'Change'}
        </button>
      </div>
    );
  }

  function renderPicker(course: CourseItem) {
    const options = pickerOptions(course.name);
    return (
      <div className="w-full rounded-xl border p-3" style={{ borderColor: isDark ? '#334155' : '#cbd5e1', backgroundColor: isDark ? '#1e293b' : '#ffffff' }}>
        <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="mb-2 text-[11px]">
          Tick the Training Matrix course(s) that <strong>{course.name}</strong> counts for. The booking list shows each person&apos;s date for these (only the ones on their home&apos;s matrix). Closest names are listed first.
        </p>
        {!linksReady && (
          <p className="mb-2 rounded-lg bg-amber-500/10 p-2 text-[11px] font-bold text-amber-500">
            The database hasn&apos;t been updated yet: run migration 20261208120000_course_matrix_links.sql in the Supabase SQL Editor first.
          </p>
        )}
        <input
          type="text"
          placeholder="Search matrix courses..."
          value={pickerSearch}
          onChange={(e) => setPickerSearch(e.target.value)}
          style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', color: isDark ? '#f1f5f9' : '#1e293b', borderColor: isDark ? '#334155' : '#cbd5e1' }}
          className="mb-2 w-full rounded-lg border p-2 text-xs outline-none"
        />
        <div className="max-h-56 space-y-1 overflow-y-auto pr-1">
          {options.map((m) => (
            <label key={m.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs hover:bg-purple-500/10" style={{ color: isDark ? '#f1f5f9' : '#1e293b' }}>
              <input
                type="checkbox"
                checked={pickerSelection.includes(m.id)}
                onChange={(e) => setPickerSelection((prev) => (e.target.checked ? [...prev, m.id] : prev.filter((id) => id !== m.id)))}
                className="h-4 w-4 rounded"
              />
              <span className="flex-1">{m.name}</span>
              <span style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[10px]">{m.homes === 0 ? 'on no home' : `${m.homes} home${m.homes === 1 ? '' : 's'}`}</span>
            </label>
          ))}
          {options.length === 0 && <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="py-2 text-center text-xs">No matrix courses match.</p>}
        </div>
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            disabled={savingLinks || !linksReady}
            onClick={() => saveLinks(course.id)}
            className="flex-1 rounded-lg bg-purple-600 py-2 text-xs font-bold text-white hover:bg-purple-700 disabled:opacity-50"
          >
            {savingLinks ? 'Saving…' : pickerSelection.length === 0 ? 'Save (none ticked: match by name)' : `Save (${pickerSelection.length})`}
          </button>
          <button
            type="button"
            onClick={() => setPickerFor(null)}
            className="rounded-lg px-4 py-2 text-xs font-bold"
            style={{ backgroundColor: isDark ? '#334155' : '#e2e8f0', color: isDark ? '#f1f5f9' : '#1e293b' }}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-md flex items-center-safe overflow-y-auto justify-center p-4 z-50">
      <div style={{ backgroundColor: isDark ? '#1e293b' : '#ffffff', borderColor: isDark ? '#334155' : '#cbd5e1' }} className="rounded-3xl p-8 w-full max-w-2xl shadow-2xl border transition-colors duration-300">
        <div className="flex justify-between items-center mb-6">
          <h2 style={{ color: isDark ? '#f1f5f9' : '#1e293b' }} className="text-2xl font-black uppercase tracking-tight">
            {editingId ? 'Edit Course' : 'Course Catalog'}
          </h2>
          <UniformButton
            variant="icon"
            className="hover:text-red-500 text-2xl transition-colors"
            style={{ color: isDark ? '#94a3b8' : '#64748b' }}
            onClick={onClose}
            aria-label="Close"
          >
            <Icon name="close" className="w-6 h-6" />
          </UniformButton>
        </div>

        {/* ADD/EDIT FORM */}
        <form onSubmit={handleAdd} style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', borderColor: isDark ? '#334155' : '#e2e8f0' }} className="p-6 rounded-2xl border mb-8">
          <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[10px] font-black uppercase mb-4">{editingId ? 'Edit Course Details' : 'Add New Course'}</p>
          
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
            <div className="md:col-span-2">
              <label style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="block text-[10px] font-black uppercase mb-2">Course Title</label>
              <input 
                type="text" 
                placeholder="e.g. First Aid, Team Teach L2" 
                required 
                style={{ backgroundColor: isDark ? '#1e293b' : '#ffffff', color: isDark ? '#f1f5f9' : '#1e293b', borderColor: isDark ? '#334155' : '#cbd5e1' }}
                className="w-full p-3 border rounded-xl outline-none focus:ring-2 focus:ring-purple-500"
                value={formData.name} 
                onChange={e => setFormData({...formData, name: e.target.value})}
              />
            </div>
            <div>
              <label style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="block text-[10px] font-black uppercase mb-2">Max Capacity</label>
              <input 
                type="number" 
                min="1"
                required 
                style={{ backgroundColor: isDark ? '#1e293b' : '#ffffff', color: isDark ? '#f1f5f9' : '#1e293b', borderColor: isDark ? '#334155' : '#cbd5e1' }}
                className="w-full p-3 border rounded-xl outline-none focus:ring-2 focus:ring-purple-500"
                value={formData.max_attendees} 
                onChange={e => setFormData({...formData, max_attendees: parseInt(e.target.value) || 1})}
              />
            </div>
          </div>

          <div className="flex gap-3">
            <UniformButton
              variant="primary"
              type="submit"
              disabled={loading}
              className="flex-1 py-3 rounded-xl font-bold shadow-lg transition-all disabled:opacity-50 hover:scale-105 active:scale-95 duration-200"
              style={{ backgroundColor: '#a855f7', color: '#fff' }}
            >
              {loading ? 'Processing...' : editingId ? '💾 Save Changes' : '➕ Add Course'}
            </UniformButton>
            {editingId && (
              <UniformButton
                variant="secondary"
                type="button"
                onClick={handleCancel}
                className="px-6 py-3 rounded-xl font-bold transition-all hover:scale-105 active:scale-95 shadow-md duration-200"
                style={{ backgroundColor: isDark ? '#334155' : '#cbd5e1', color: isDark ? '#f1f5f9' : '#1e293b' }}
              >
                Cancel ✕
              </UniformButton>
            )}
          </div>
        </form>

        {/* COURSES LIST */}
        <div>
          <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[10px] font-black uppercase mb-4 tracking-widest">Available Courses</p>
          <div className="space-y-3 max-h-80 overflow-y-auto pr-2 custom-scrollbar">
            {courses.length === 0 ? (
              <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-sm text-center py-8">No courses added yet</p>
            ) : (
              courses.map(course => (
                <div key={course.id} style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', borderColor: isDark ? '#334155' : '#e2e8f0' }} className="p-4 border rounded-2xl flex flex-wrap justify-between items-center gap-y-3 group transition-all hover:border-purple-500">
                  <div className="flex-1">
                    <p style={{ color: isDark ? '#f1f5f9' : '#1e293b' }} className="font-bold text-lg">{course.name}</p>
                    <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[10px] font-black uppercase tracking-widest mt-1">Max Capacity: <span style={{ color: '#a855f7' }} className="font-black">{course.max_attendees} Attendees</span></p>
                    {renderMatrixLine(course)}
                  </div>
                  <div className="flex gap-2">
                    <UniformButton
                      variant="primary"
                      className="p-3 rounded-lg font-bold transition-all hover:scale-110 active:scale-95 shadow-md hover:shadow-lg duration-200"
                      style={{ backgroundColor: '#2563eb', color: '#fff' }}
                      onClick={() => handleEdit(course)}
                    >
                      ✏️
                    </UniformButton>
                    <UniformButton
                      variant="secondary"
                      className="p-3 rounded-lg font-bold transition-all hover:scale-110 active:scale-95 shadow-md hover:shadow-lg duration-200"
                      style={{ backgroundColor: '#f97316', color: '#fff' }}
                      onClick={() => handleCancelCourse(course.id, course.name)}
                      title="Cancel this course and remove all participants"
                    >
                      ❌
                    </UniformButton>
                    <UniformButton
                      variant="danger"
                      className="p-3 rounded-lg font-bold transition-all hover:scale-110 active:scale-95 shadow-md hover:shadow-lg duration-200"
                      style={{ backgroundColor: '#dc2626', color: '#fff' }}
                      onClick={() => handleDelete(course.id)}
                    >
                      🗑️
                    </UniformButton>
                  </div>
                  {pickerFor === course.id && renderPicker(course)}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
