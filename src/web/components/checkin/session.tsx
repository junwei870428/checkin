import { createContext, useContext, useMemo } from 'react';
import { Outlet, useParams } from 'react-router-dom';
import { useAuth } from '../../auth';

export interface CheckinSession {
  apiBase: string;
  cacheKey: string;
  label: string;
  stationsPath: string;
  scanPath: string;
  backTo: string | null;
}

export const userCacheKey = (userId: string, eventId: string) => `u.${userId}.${eventId}`;

const SessionCtx = createContext<CheckinSession | null>(null);

export function CheckinSessionRoute() {
  const { me } = useAuth();
  const { id } = useParams();
  const session = useMemo((): CheckinSession | null => {
    if (me?.type === 'staff') {
      return { apiBase: '/checkin', cacheKey: me.id, label: me.account, stationsPath: '/checkin/stations', scanPath: '/checkin', backTo: null };
    }
    if (me?.type !== 'user' || !id) return null;
    const page = `/admin/events/${encodeURIComponent(id)}`;
    return {
      apiBase: `/events/${encodeURIComponent(id)}/checkin`,
      cacheKey: userCacheKey(me.id, id),
      label: me.name,
      stationsPath: `${page}/checkin/stations`,
      scanPath: `${page}/checkin`,
      backTo: page,
    };
  }, [me, id]);
  return session && <SessionCtx.Provider value={session}><Outlet /></SessionCtx.Provider>;
}

export function useCheckinSession(): CheckinSession {
  const v = useContext(SessionCtx);
  if (!v) throw new Error('useCheckinSession 必須在 CheckinSessionRoute 內使用');
  return v;
}
