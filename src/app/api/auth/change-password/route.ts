import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireRole } from '@/lib/apiAuth';

export const dynamic = 'force-dynamic';

/**
 * Change your own password (My Profile).
 * The current password is checked first, so a signed-in browser left open
 * can't be used to set a new password without knowing the old one.
 * Auth works by bearer token or, if that's stale, by the cookie session.
 */
export async function POST(request: NextRequest) {
  try {
    const authz = await requireRole(['staff', 'manager', 'scheduler', 'admin']);
    if ('error' in authz) return authz.error;

    const body = await request.json().catch(() => ({}));
    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';

    if (!currentPassword || !newPassword) {
      return NextResponse.json({ error: 'Please enter your current password and a new password.' }, { status: 400 });
    }

    if (newPassword.length < 8) {
      return NextResponse.json({ error: 'Your new password must be at least 8 characters.' }, { status: 400 });
    }

    if (newPassword === currentPassword) {
      return NextResponse.json({ error: 'Your new password must be different from your current one.' }, { status: 400 });
    }

    // The login email lives on the auth user (the profile email can differ).
    const { data: authUser, error: authUserError } = await authz.service.auth.admin.getUserById(authz.userId);
    const loginEmail = authUser?.user?.email;
    if (authUserError || !loginEmail) {
      console.error('Change password: could not load login email', authUserError);
      return NextResponse.json({ error: 'Could not find your login. Please sign out and back in, then try again.' }, { status: 500 });
    }

    // Check the current password with a throwaway client that keeps no session.
    // (Don't sign it out afterwards: a global sign-out would end the user's real sessions.)
    const checkClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL || '',
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
      { auth: { persistSession: false, autoRefreshToken: false } }
    );
    const { data: checkData, error: checkError } = await checkClient.auth.signInWithPassword({
      email: loginEmail,
      password: currentPassword,
    });

    if (checkError || checkData.user?.id !== authz.userId) {
      const tooMany = checkError?.status === 429;
      return NextResponse.json(
        { error: tooMany ? 'Too many attempts. Please wait a few minutes and try again.' : 'Your current password is incorrect.' },
        { status: tooMany ? 429 : 400 }
      );
    }

    const { error } = await authz.service.auth.admin.updateUserById(authz.userId, {
      password: newPassword,
    });

    if (error) {
      console.error('Password update error:', error);
      return NextResponse.json({ error: error.message || 'Failed to update password.' }, { status: 400 });
    }

    // Mark password_needs_change as false
    const { error: profileError } = await authz.service
      .from('profiles')
      .update({ password_needs_change: false })
      .eq('id', authz.userId);

    if (profileError) {
      console.warn('Could not update password_needs_change flag:', profileError);
    }

    return NextResponse.json({ success: true, message: 'Password updated successfully' });
  } catch (error) {
    console.error('Change password error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
