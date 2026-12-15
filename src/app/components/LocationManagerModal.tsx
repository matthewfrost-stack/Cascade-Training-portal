'use client';

import { useState, useEffect } from 'react';
import { supabase } from '@/lib/supabase';
import Icon from './Icon';

type Regulator = '' | 'CQC' | 'Ofsted';
interface ManagedLocation { id: string; name: string; accessible_office_regions?: string[] | null; manager_email?: string | null; regulator?: Regulator | null; diploma_required?: boolean | null; care_cert_required?: boolean | null }

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Empty is allowed (the monthly email then goes to the training inbox). */
function cleanManagerEmail(value: string): { value: string | null; error?: string } {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return { value: null };
  if (!EMAIL_PATTERN.test(trimmed)) return { value: null, error: 'Please enter a valid managers\' email address, e.g. oakwood-managers@cascade-care.com' };
  return { value: trimmed };
}
interface ManagedVenue { id: string; name: string; office_region?: string | null }

export default function LocationManagerModal({ onClose }: { onClose: () => void }) {
  const [locations, setLocations] = useState<ManagedLocation[]>([]);
  const [venues, setVenues] = useState<ManagedVenue[]>([]);
  const [newLocationName, setNewLocationName] = useState('');
  const [newLocationAccessible, setNewLocationAccessible] = useState<string[]>(['Hull']);
  const [newLocationManagerEmail, setNewLocationManagerEmail] = useState('');
  const [newLocationRegulator, setNewLocationRegulator] = useState<Regulator>('');
  const [newLocationDiploma, setNewLocationDiploma] = useState(false);
  const [newLocationCareCert, setNewLocationCareCert] = useState(true);
  const [editingLocationId, setEditingLocationId] = useState<string | null>(null);
  const [editingLocationName, setEditingLocationName] = useState('');
  const [editingLocationAccessible, setEditingLocationAccessible] = useState<string[]>(['Hull']);
  const [editingLocationManagerEmail, setEditingLocationManagerEmail] = useState('');
  const [editingLocationRegulator, setEditingLocationRegulator] = useState<Regulator>('');
  const [editingLocationDiploma, setEditingLocationDiploma] = useState(false);
  const [editingLocationCareCert, setEditingLocationCareCert] = useState(true);
  const [newVenueName, setNewVenueName] = useState('');
  const [newVenueOffice, setNewVenueOffice] = useState('Hull');
  const [editingVenueId, setEditingVenueId] = useState<string | null>(null);
  const [editingVenueName, setEditingVenueName] = useState('');
  const [editingVenueOffice, setEditingVenueOffice] = useState('Hull');
  const [loading, setLoading] = useState(false);
  const [isDark, setIsDark] = useState(true);
  const [activeTab, setActiveTab] = useState<'locations' | 'venues'>('locations');

  useEffect(() => { 
    checkTheme();
    fetchData(); 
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

  async function fetchData() {
    const { data: locData } = await supabase.from('locations').select('*').order('name');
    // Deduplicate locations by id to prevent duplicates in dropdown
    const uniqueLocations = locData ? Array.from(new Map(locData.map((loc) => [loc.id, loc])).values()) as ManagedLocation[] : [];
    setLocations(uniqueLocations);
    
    const { data: venueData } = await supabase.from('venues').select('*').order('name');
    setVenues(venueData || []);
  }

  /**
   * Level 3 safety check before saving a home. Asks first if an Ofsted home that
   * isn't a school is left without the Level 3 tick, or if the save would take a
   * home off the Level 3 tracker. Returns false if the user cancels.
   */
  const confirmLevel3 = (name: string, regulator: string, ticked: boolean, wasTicked: boolean) => {
    const willBeTicked = regulator === 'Ofsted' && ticked;
    const label = name.trim() || 'This home';
    if (wasTicked && !willBeTicked) {
      return confirm(`This takes ${label} off the Level 3 Diploma tracker, so its staff will no longer be listed there. Continue?`);
    }
    if (regulator === 'Ofsted' && !ticked && !/school/i.test(name)) {
      return confirm(`${label} is an Ofsted home but isn't ticked for the Level 3 Diploma, so its staff won't appear on the Level 3 tracker. Save anyway?`);
    }
    return true;
  };

  const handleAddLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLocationName.trim()) return;
    const managerEmail = cleanManagerEmail(newLocationManagerEmail);
    if (managerEmail.error) { alert(managerEmail.error); return; }
    if (!confirmLevel3(newLocationName, newLocationRegulator, newLocationDiploma, false)) return;
    setLoading(true);
    try {
      const { error } = await supabase.from('locations').insert([{ 
        name: newLocationName, 
        accessible_office_regions: newLocationAccessible,
        ...(managerEmail.value ? { manager_email: managerEmail.value } : {}),
        ...(newLocationRegulator ? { regulator: newLocationRegulator } : {}),
        ...(newLocationRegulator === 'Ofsted' && newLocationDiploma ? { diploma_required: true } : {}),
        // Every home needs it by default; only send the setting when it's switched off (e.g. a school).
        ...(!newLocationCareCert ? { care_cert_required: false } : {}),
      }]);
      if (error) throw error;
      setNewLocationName('');
      setNewLocationAccessible(['Hull']);
      setNewLocationManagerEmail('');
      setNewLocationRegulator('');
      setNewLocationDiploma(false);
      setNewLocationCareCert(true);
      fetchData();
    } catch (error: unknown) {
      alert(error instanceof Error ? error.message : 'Unable to add location');
    } finally {
      setLoading(false);
    }
  };

  const handleAddVenue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newVenueName.trim()) return;
    setLoading(true);
    try {
      const { error } = await supabase.from('venues').insert([{ name: newVenueName, office_region: newVenueOffice }]);
      if (error) throw error;
      setNewVenueName('');
      setNewVenueOffice('Hull');
      fetchData();
    } catch (error: unknown) {
      alert(error instanceof Error ? error.message : 'Unable to add venue');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteLocation = async (id: string) => {
    if (!confirm("Delete this staff location? Staff assigned to this location will be affected.")) return;
    try {
      const { error } = await supabase.from('locations').delete().eq('id', id);
      if (error) throw error;
      fetchData();
    } catch (error: unknown) {
      alert(error instanceof Error ? error.message : 'Unable to delete location');
    }
  };

  const handleEditLocation = (loc: ManagedLocation) => {
    setEditingLocationId(loc.id);
    setEditingLocationName(loc.name);
    setEditingLocationAccessible(loc.accessible_office_regions || ['Hull']);
    setEditingLocationManagerEmail(loc.manager_email || '');
    setEditingLocationRegulator(loc.regulator || '');
    setEditingLocationDiploma(loc.diploma_required === true);
    setEditingLocationCareCert(loc.care_cert_required !== false);
  };

  const handleSaveLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLocationId || !editingLocationName.trim()) return;
    const managerEmail = cleanManagerEmail(editingLocationManagerEmail);
    if (managerEmail.error) { alert(managerEmail.error); return; }
    const wasTicked = locations.find((l) => l.id === editingLocationId)?.diploma_required === true;
    if (!confirmLevel3(editingLocationName, editingLocationRegulator, editingLocationDiploma, wasTicked)) return;
    setLoading(true);
    try {
      const { error } = await supabase.from('locations').update({
        name: editingLocationName,
        accessible_office_regions: editingLocationAccessible,
        manager_email: managerEmail.value,
        regulator: editingLocationRegulator || null,
        // Only Ofsted children's homes need the Level 3 Diploma.
        diploma_required: editingLocationRegulator === 'Ofsted' && editingLocationDiploma,
        // Schools don't need the Care Certificate.
        care_cert_required: editingLocationCareCert,
      }).eq('id', editingLocationId);
      if (error) {
        if (error.code === 'PGRST204' || /manager_email|regulator|diploma_required|care_cert_required/.test(error.message || '')) {
          throw new Error('These fields need a database update first. Run the latest Supabase migration.');
        }
        throw error;
      }
      setEditingLocationId(null);
      setEditingLocationName('');
      setEditingLocationAccessible(['Hull']);
      setEditingLocationManagerEmail('');
      setEditingLocationRegulator('');
      await fetchData();
    } catch (error: unknown) {
      alert(error instanceof Error ? error.message : 'Failed to save location');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteVenue = async (id: string) => {
    if (!confirm("Delete this training venue? Events at this venue will be affected.")) return;
    try {
      const { error } = await supabase.from('venues').delete().eq('id', id);
      if (error) throw error;
      fetchData();
    } catch (error: unknown) {
      alert(error instanceof Error ? error.message : 'Unable to delete venue');
    }
  };

  const handleEditVenue = (venue: ManagedVenue) => {
    setEditingVenueId(venue.id);
    setEditingVenueName(venue.name);
    setEditingVenueOffice(venue.office_region || 'Hull');
  };

  const handleSaveVenue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingVenueId || !editingVenueName.trim()) return;
    setLoading(true);
    try {
      const { error } = await supabase.from('venues').update({
        name: editingVenueName,
        office_region: editingVenueOffice
      }).eq('id', editingVenueId);
      if (error) throw error;
      setEditingVenueId(null);
      setEditingVenueName('');
      setEditingVenueOffice('Hull');
      await fetchData();
    } catch (error: unknown) {
      alert(error instanceof Error ? error.message : 'Failed to save venue');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-md flex items-center-safe overflow-y-auto justify-center p-4 z-50">
      <div style={{ backgroundColor: isDark ? '#1e293b' : '#ffffff', borderColor: isDark ? '#334155' : '#cbd5e1' }} className="rounded-3xl p-8 w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-2xl border transition-colors duration-300">
        <div className="flex justify-between items-center mb-6">
          <h2 style={{ color: isDark ? '#f1f5f9' : '#1e293b' }} className="text-2xl font-black uppercase tracking-tight">Manage Locations & Venues</h2>
          <button onClick={onClose} style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="hover:text-red-500 text-2xl transition-colors" aria-label="Close">
            <Icon name="close" className="w-6 h-6" />
          </button>
        </div>

        {/* TAB NAVIGATION */}
        <div className="flex gap-4 mb-6">
          <button
            onClick={() => setActiveTab('locations')}
            style={{
              backgroundColor: activeTab === 'locations' ? '#2563eb' : (isDark ? '#0f172a' : '#f1f5f9'),
              color: activeTab === 'locations' ? '#ffffff' : (isDark ? '#94a3b8' : '#64748b')
            }}
            className="flex-1 py-3 rounded-xl font-black uppercase text-sm transition-all"
          >
            📍 Staff Locations
          </button>
          <button
            onClick={() => setActiveTab('venues')}
            style={{
              backgroundColor: activeTab === 'venues' ? '#a855f7' : (isDark ? '#0f172a' : '#f1f5f9'),
              color: activeTab === 'venues' ? '#ffffff' : (isDark ? '#94a3b8' : '#64748b')
            }}
            className="flex-1 py-3 rounded-xl font-black uppercase text-sm transition-all"
          >
            🏢 Training Venues
          </button>
        </div>

        {/* STAFF LOCATIONS TAB */}
        {activeTab === 'locations' && (
          <div>
            {editingLocationId ? (
              <>
                <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[10px] font-black uppercase mb-4">Edit Staff Location</p>
                <form onSubmit={handleSaveLocation} className="space-y-3 mb-6">
                  <input 
                    type="text" 
                    required 
                    placeholder="e.g. Felix House"
                    style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', color: isDark ? '#f1f5f9' : '#1e293b', borderColor: isDark ? '#334155' : '#cbd5e1' }}
                    className="w-full p-3 border rounded-xl outline-none focus:ring-2 focus:ring-blue-500"
                    value={editingLocationName} 
                    onChange={(e) => setEditingLocationName(e.target.value)}
                  />

                  <div>
                    <label style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[9px] font-black uppercase block mb-2">Managers&rsquo; email (Google Group)</label>
                    <input
                      type="email"
                      placeholder="e.g. oakwood-managers@cascade-care.com"
                      style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', color: isDark ? '#f1f5f9' : '#1e293b', borderColor: isDark ? '#334155' : '#cbd5e1' }}
                      className="w-full p-3 border rounded-xl outline-none focus:ring-2 focus:ring-blue-500"
                      value={editingLocationManagerEmail}
                      onChange={(e) => setEditingLocationManagerEmail(e.target.value)}
                    />
                    <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[11px] mt-1">Receives the monthly &ldquo;training due&rdquo; email. Leave blank to send it to the training inbox.</p>
                  </div>

                  <div>
                    <label style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[9px] font-black uppercase block mb-2">Regulated by</label>
                    <select
                      value={editingLocationRegulator}
                      onChange={(e) => setEditingLocationRegulator(e.target.value as Regulator)}
                      style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', color: isDark ? '#f1f5f9' : '#1e293b', borderColor: isDark ? '#334155' : '#cbd5e1' }}
                      className="w-full p-3 border rounded-xl outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="">Not set</option>
                      <option value="CQC">CQC (adult care)</option>
                      <option value="Ofsted">Ofsted (children&rsquo;s home)</option>
                    </select>
                    {editingLocationRegulator === 'Ofsted' && (
                      <label className="flex items-start gap-2 mt-3">
                        <input type="checkbox" checked={editingLocationDiploma} onChange={(e) => setEditingLocationDiploma(e.target.checked)} className="w-4 h-4 rounded mt-0.5" />
                        <span style={{ color: isDark ? '#cbd5e1' : '#1e293b' }} className="text-sm font-bold">
                          Children&rsquo;s home &ndash; Level 3 Diploma required
                          <span style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="block text-[11px] font-normal">Staff must hold the Level 3 Diploma in Residential Childcare within 2 years of starting. Leave unticked for schools.</span>
                        </span>
                      </label>
                    )}
                    <label className="flex items-start gap-2 mt-3">
                      <input type="checkbox" checked={editingLocationCareCert} onChange={(e) => setEditingLocationCareCert(e.target.checked)} className="w-4 h-4 rounded mt-0.5" />
                      <span style={{ color: isDark ? '#cbd5e1' : '#1e293b' }} className="text-sm font-bold">
                        Care Certificate required
                        <span style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="block text-[11px] font-normal">New staff must complete the Care Certificate within 12 weeks of starting. Untick for schools.</span>
                      </span>
                    </label>
                  </div>

                  <div>
                    <label style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[9px] font-black uppercase block mb-2">Can Access</label>
                    <div className="flex gap-4">
                      <label className="flex items-center gap-2">
                        <input 
                          type="checkbox" 
                          checked={editingLocationAccessible.includes('Hull')}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setEditingLocationAccessible([...editingLocationAccessible, 'Hull']);
                            } else {
                              setEditingLocationAccessible(editingLocationAccessible.filter(o => o !== 'Hull'));
                            }
                          }}
                          className="w-4 h-4 rounded"
                        />
                        <span style={{ color: isDark ? '#cbd5e1' : '#1e293b' }} className="text-sm font-bold">Hull Courses</span>
                      </label>
                      <label className="flex items-center gap-2">
                        <input 
                          type="checkbox" 
                          checked={editingLocationAccessible.includes('Norwich')}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setEditingLocationAccessible([...editingLocationAccessible, 'Norwich']);
                            } else {
                              setEditingLocationAccessible(editingLocationAccessible.filter(o => o !== 'Norwich'));
                            }
                          }}
                          className="w-4 h-4 rounded"
                        />
                        <span style={{ color: isDark ? '#cbd5e1' : '#1e293b' }} className="text-sm font-bold">Norwich Courses</span>
                      </label>
                    </div>
                  </div>

                  <div className="flex gap-2">
                    <button 
                      type="submit"
                      disabled={loading || editingLocationAccessible.length === 0} 
                      style={{ backgroundColor: '#2563eb' }}
                      className="flex-1 text-white p-3 rounded-xl font-bold transition-all disabled:opacity-50 hover:scale-105 active:scale-95 duration-200"
                    >
                      {loading ? 'Saving...' : '💾 Save Changes'}
                    </button>
                    <button 
                      type="button"
                      onClick={() => setEditingLocationId(null)}
                      style={{ backgroundColor: isDark ? '#334155' : '#cbd5e1', color: isDark ? '#f1f5f9' : '#1e293b' }}
                      className="flex-1 p-3 rounded-xl font-bold transition-all hover:scale-105 active:scale-95 duration-200"
                    >
                      Cancel ✕
                    </button>
                  </div>
                </form>
              </>
            ) : (
              <>
                <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[10px] font-black uppercase mb-4">Add New Staff Location</p>
                <form onSubmit={handleAddLocation} className="space-y-3 mb-6">
                  <input 
                    type="text" 
                    required 
                    placeholder="e.g. Felix House"
                    style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', color: isDark ? '#f1f5f9' : '#1e293b', borderColor: isDark ? '#334155' : '#cbd5e1' }}
                    className="w-full p-3 border rounded-xl outline-none focus:ring-2 focus:ring-blue-500"
                    value={newLocationName} 
                    onChange={(e) => setNewLocationName(e.target.value)}
                  />

                  <div>
                    <label style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[9px] font-black uppercase block mb-2">Managers&rsquo; email (Google Group)</label>
                    <input
                      type="email"
                      placeholder="e.g. oakwood-managers@cascade-care.com"
                      style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', color: isDark ? '#f1f5f9' : '#1e293b', borderColor: isDark ? '#334155' : '#cbd5e1' }}
                      className="w-full p-3 border rounded-xl outline-none focus:ring-2 focus:ring-blue-500"
                      value={newLocationManagerEmail}
                      onChange={(e) => setNewLocationManagerEmail(e.target.value)}
                    />
                    <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[11px] mt-1">Receives the monthly &ldquo;training due&rdquo; email. Leave blank to send it to the training inbox.</p>
                  </div>

                  <div>
                    <label style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[9px] font-black uppercase block mb-2">Regulated by</label>
                    <select
                      value={newLocationRegulator}
                      onChange={(e) => setNewLocationRegulator(e.target.value as Regulator)}
                      style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', color: isDark ? '#f1f5f9' : '#1e293b', borderColor: isDark ? '#334155' : '#cbd5e1' }}
                      className="w-full p-3 border rounded-xl outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="">Not set</option>
                      <option value="CQC">CQC (adult care)</option>
                      <option value="Ofsted">Ofsted (children&rsquo;s home)</option>
                    </select>
                    {newLocationRegulator === 'Ofsted' && (
                      <label className="flex items-start gap-2 mt-3">
                        <input type="checkbox" checked={newLocationDiploma} onChange={(e) => setNewLocationDiploma(e.target.checked)} className="w-4 h-4 rounded mt-0.5" />
                        <span style={{ color: isDark ? '#cbd5e1' : '#1e293b' }} className="text-sm font-bold">
                          Children&rsquo;s home &ndash; Level 3 Diploma required
                          <span style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="block text-[11px] font-normal">Staff must hold the Level 3 Diploma in Residential Childcare within 2 years of starting. Leave unticked for schools.</span>
                        </span>
                      </label>
                    )}
                    <label className="flex items-start gap-2 mt-3">
                      <input type="checkbox" checked={newLocationCareCert} onChange={(e) => setNewLocationCareCert(e.target.checked)} className="w-4 h-4 rounded mt-0.5" />
                      <span style={{ color: isDark ? '#cbd5e1' : '#1e293b' }} className="text-sm font-bold">
                        Care Certificate required
                        <span style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="block text-[11px] font-normal">New staff must complete the Care Certificate within 12 weeks of starting. Untick for schools.</span>
                      </span>
                    </label>
                  </div>

                  <div>
                    <label style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[9px] font-black uppercase block mb-2">Can Access</label>
                    <div className="flex gap-4">
                      <label className="flex items-center gap-2">
                        <input 
                          type="checkbox" 
                          checked={newLocationAccessible.includes('Hull')}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setNewLocationAccessible([...newLocationAccessible, 'Hull']);
                            } else {
                              setNewLocationAccessible(newLocationAccessible.filter(o => o !== 'Hull'));
                            }
                          }}
                          className="w-4 h-4 rounded"
                        />
                        <span style={{ color: isDark ? '#cbd5e1' : '#1e293b' }} className="text-sm font-bold">Hull Courses</span>
                      </label>
                      <label className="flex items-center gap-2">
                        <input 
                          type="checkbox" 
                          checked={newLocationAccessible.includes('Norwich')}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setNewLocationAccessible([...newLocationAccessible, 'Norwich']);
                            } else {
                              setNewLocationAccessible(newLocationAccessible.filter(o => o !== 'Norwich'));
                            }
                          }}
                          className="w-4 h-4 rounded"
                        />
                        <span style={{ color: isDark ? '#cbd5e1' : '#1e293b' }} className="text-sm font-bold">Norwich Courses</span>
                      </label>
                    </div>
                  </div>

                  <button 
                    disabled={loading || newLocationAccessible.length === 0} 
                    style={{ backgroundColor: '#2563eb' }}
                    className="w-full text-white p-3 rounded-xl font-bold transition-all disabled:opacity-50"
                  >
                    {loading ? 'Adding...' : 'Add Location'}
                  </button>
                </form>
              </>
            )}

            <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[10px] font-black uppercase mb-3">Staff Locations List</p>
            <div className="space-y-2 max-h-64 overflow-y-auto pr-2 custom-scrollbar">
              {locations.length === 0 ? (
                <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-sm text-center py-8">No locations added yet</p>
              ) : (
                locations.map(loc => (
                  <div key={loc.id} style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', borderColor: isDark ? '#334155' : '#e2e8f0' }} className="p-4 border rounded-xl flex justify-between items-center group transition-all">
                    <div>
                      <p style={{ color: isDark ? '#f1f5f9' : '#1e293b' }} className="font-bold">{loc.name}</p>
                      <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[9px] font-bold mt-1">Can Access: {loc.accessible_office_regions?.join(', ') || 'Hull'}</p>
                      <p style={{ color: loc.manager_email ? (isDark ? '#94a3b8' : '#64748b') : '#d97706' }} className="text-[9px] font-bold mt-0.5">{loc.manager_email ? `📧 ${loc.manager_email}` : '📧 No managers\' email set'}</p>
                      <p style={{ color: loc.regulator ? (isDark ? '#94a3b8' : '#64748b') : '#d97706' }} className="text-[9px] font-bold mt-0.5">{loc.regulator ? `🏛️ Regulated by ${loc.regulator}` : '🏛️ Regulator not set'}</p>
                      {loc.diploma_required && <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[9px] font-bold mt-0.5">🎓 Level 3 Diploma required</p>}
                      {loc.care_cert_required === false && <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[9px] font-bold mt-0.5">🩺 Care Certificate not required</p>}
                    </div>
                    <div className="flex gap-2">
                      <button 
                        onClick={() => handleEditLocation(loc)}
                        className="p-2 rounded-lg hover:bg-blue-600 hover:text-white text-blue-400 transition-all hover:scale-110 active:scale-95 shadow-md hover:shadow-lg duration-200"
                      >
                        ✏️
                      </button>
                      <button 
                        onClick={() => handleDeleteLocation(loc.id)}
                        className="p-2 rounded-lg hover:bg-red-600 hover:text-white text-red-400 transition-all hover:scale-110 active:scale-95 shadow-md hover:shadow-lg duration-200"
                      >
                        🗑️
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* TRAINING VENUES TAB */}
        {activeTab === 'venues' && (
          <div>
            {editingVenueId ? (
              <>
                <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[10px] font-black uppercase mb-4">Edit Training Venue</p>
                <form onSubmit={handleSaveVenue} className="space-y-3 mb-6">
                  <input 
                    type="text" 
                    required 
                    placeholder="e.g. Conference Room A"
                    style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', color: isDark ? '#f1f5f9' : '#1e293b', borderColor: isDark ? '#334155' : '#cbd5e1' }}
                    className="w-full p-3 border rounded-xl outline-none focus:ring-2 focus:ring-purple-500"
                    value={editingVenueName} 
                    onChange={(e) => setEditingVenueName(e.target.value)}
                  />

                  <div>
                    <label style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[9px] font-black uppercase block mb-2">Office Location</label>
                    <select
                      value={editingVenueOffice}
                      onChange={(e) => setEditingVenueOffice(e.target.value)}
                      style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', color: isDark ? '#f1f5f9' : '#1e293b', borderColor: isDark ? '#334155' : '#cbd5e1' }}
                      className="w-full p-3 border rounded-xl outline-none focus:ring-2 focus:ring-purple-500"
                    >
                      <option value="Hull">Hull Office</option>
                      <option value="Norwich">Norwich Office</option>
                    </select>
                  </div>

                  <div className="flex gap-2">
                    <button 
                      type="submit"
                      disabled={loading} 
                      style={{ backgroundColor: '#a855f7' }}
                      className="flex-1 text-white p-3 rounded-xl font-bold transition-all disabled:opacity-50 hover:scale-105 active:scale-95 duration-200"
                    >
                      {loading ? 'Saving...' : '💾 Save Changes'}
                    </button>
                    <button 
                      type="button"
                      onClick={() => setEditingVenueId(null)}
                      style={{ backgroundColor: isDark ? '#334155' : '#cbd5e1', color: isDark ? '#f1f5f9' : '#1e293b' }}
                      className="flex-1 p-3 rounded-xl font-bold transition-all hover:scale-105 active:scale-95 duration-200"
                    >
                      Cancel ✕
                    </button>
                  </div>
                </form>
              </>
            ) : (
              <>
                <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[10px] font-black uppercase mb-4">Add New Training Venue</p>
                <form onSubmit={handleAddVenue} className="flex gap-2 mb-6">
                  <input 
                    type="text" 
                    required 
                    placeholder="e.g. Conference Room A"
                    style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', color: isDark ? '#f1f5f9' : '#1e293b', borderColor: isDark ? '#334155' : '#cbd5e1' }}
                    className="flex-1 p-3 border rounded-xl outline-none focus:ring-2 focus:ring-purple-500"
                    value={newVenueName} 
                    onChange={(e) => setNewVenueName(e.target.value)}
                  />
                  <select
                    value={newVenueOffice}
                    onChange={(e) => setNewVenueOffice(e.target.value)}
                    style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', color: isDark ? '#f1f5f9' : '#1e293b', borderColor: isDark ? '#334155' : '#cbd5e1' }}
                    className="p-3 border rounded-xl outline-none focus:ring-2 focus:ring-purple-500"
                  >
                    <option value="Hull">Hull Office</option>
                    <option value="Norwich">Norwich Office</option>
                  </select>
                  <button 
                    disabled={loading} 
                    style={{ backgroundColor: '#a855f7' }}
                    className="text-white px-5 rounded-xl font-bold transition-all disabled:opacity-50"
                  >
                    +
                  </button>
                </form>
              </>
            )}

            <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[10px] font-black uppercase mb-3">Training Venues List</p>
            <div className="space-y-2 max-h-64 overflow-y-auto pr-2 custom-scrollbar">
              {venues.length === 0 ? (
                <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-sm text-center py-8">No venues added yet</p>
              ) : (
                venues.map(venue => (
                  <div key={venue.id} style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', borderColor: isDark ? '#334155' : '#e2e8f0' }} className="p-4 border rounded-xl flex justify-between items-center group transition-all">
                    <div>
                      <p style={{ color: isDark ? '#f1f5f9' : '#1e293b' }} className="font-bold">{venue.name}</p>
                      <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[9px] uppercase font-black">🏢 {venue.office_region || 'Hull'} Office</p>
                    </div>
                    <div className="flex gap-2">
                      <button 
                        onClick={() => handleEditVenue(venue)}
                        className="p-2 rounded-lg hover:bg-blue-600 hover:text-white text-blue-400 transition-all hover:scale-110 active:scale-95 shadow-md hover:shadow-lg duration-200"
                      >
                        ✏️
                      </button>
                      <button 
                        onClick={() => handleDeleteVenue(venue.id)}
                        className="p-2 rounded-lg hover:bg-red-600 hover:text-white text-red-400 transition-all hover:scale-110 active:scale-95 shadow-md hover:shadow-lg duration-200"
                      >
                        🗑️
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
