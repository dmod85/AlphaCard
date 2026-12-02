'use client';

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { supabase } from '@/app/lib/supabase';

/**
 * Wires an existing sales-list state setter up to Supabase Realtime on
 * ebay_sales (enabled in 20260804_packing_slip_printed.sql — the same
 * publication the local packing-slip print agent listens on). Merges
 * INSERT/UPDATE/DELETE events into whatever state the caller already
 * manages via fetch/sync.
 *
 * Idle tabs do not hold a subscription: when the tab is hidden the channel is
 * removed, and when it becomes visible again the channel is re-created and
 * `onResume` is called once so the caller can reload anything missed while
 * the tab was hidden. (`onResume` is not called on the first connect.)
 */
export function useSalesRealtimeSync<T extends { id: string }>(
  setSales: Dispatch<SetStateAction<T[]>>,
  onResume: () => void | Promise<void> = noop
) {
  const [isConnected, setIsConnected] = useState(false);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);

  // Keep the latest onResume without re-running the subscription effect.
  const onResumeRef = useRef(onResume);
  useEffect(() => {
    onResumeRef.current = onResume;
  }, [onResume]);

  useEffect(() => {
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let hasBeenHidden = false;

    const subscribe = () => {
      if (channel) return;
      const ch = supabase
        .channel('ebay-sales-realtime')
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'ebay_sales' },
          (payload) => {
            const row = payload.new as T;
            setSales((prev) => (prev.some((s) => s.id === row.id) ? prev : [row, ...prev]));
            setLastUpdate(new Date());
          }
        )
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'ebay_sales' },
          (payload) => {
            const row = payload.new as T;
            setSales((prev) => prev.map((s) => (s.id === row.id ? { ...s, ...row } : s)));
            setLastUpdate(new Date());
          }
        )
        .on(
          'postgres_changes',
          { event: 'DELETE', schema: 'public', table: 'ebay_sales' },
          (payload) => {
            const oldRow = payload.old as { id: string };
            setSales((prev) => prev.filter((s) => s.id !== oldRow.id));
            setLastUpdate(new Date());
          }
        )
        .subscribe((status) => {
          if (channel === ch) setIsConnected(status === 'SUBSCRIBED');
        });
      channel = ch;
    };

    const unsubscribe = () => {
      if (!channel) return;
      const ch = channel;
      channel = null;
      setIsConnected(false);
      supabase.removeChannel(ch);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hasBeenHidden = true;
        unsubscribe();
      } else if (!channel) {
        subscribe();
        if (hasBeenHidden) {
          hasBeenHidden = false;
          // One resync for whatever changed while we were not listening.
          Promise.resolve(onResumeRef.current()).catch(() => {});
        }
      }
    };

    // Don't open a channel for a tab that loads in the background.
    if (document.visibilityState === 'hidden') {
      hasBeenHidden = true;
    } else {
      subscribe();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      unsubscribe();
    };
  }, [setSales]);

  return { isConnected, lastUpdate };
}

function noop() {}
