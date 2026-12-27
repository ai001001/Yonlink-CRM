/**
 * 登录状态上下文。会话有效性始终以服务端 /api/auth/me 为准。
 * Auth state context. Session validity is always decided by the server (/api/auth/me).
 */
'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, getToken, setToken, STATIC_PREVIEW } from '@/lib/api';
import { setFieldAccess, type FieldAccessRules } from '@/lib/field-access';

/** 当前用户 / Current user */
export interface Me {
  id: string;
  name: string;
  email: string;
  role: 'ADMIN' | 'MANAGER' | 'SALES' | 'READONLY';
  /** 自定义角色（有则显示其名称）/ custom role (its name is shown when set) */
  customRole?: { id: string; name: string } | null;
  isDemo: boolean;
  /** 服务端返回的权限点（仅用于界面显示，服务端仍逐请求校验）/ permissions from the server (UI only) */
  permissions: string[];
  /** 组织要求两步验证而本人未启用：只能先完成设置 / required two-step setup pending: only the setup is available */
  mfaSetupRequired?: boolean;
  /** 须先修改管理员设置的密码 / an admin-set password must be changed first */
  passwordChangeRequired?: boolean;
  /** 平台管理员 / platform admin */
  platformAdmin?: boolean;
  /** 公司到期时间 / the company's expiry */
  orgExpiresAt?: string | null;
  /** 字段权限（隐藏、只读的字段）/ field-level rules (hidden and read-only fields) */
  fieldAccess?: FieldAccessRules;
  /** 可编辑范围：自己及下属、读写共享给自己的负责人（系统管理员为 null）/ editable scope: the team and read/write-shared owners (null for admins) */
  access?: { owners: string[]; writable: Partial<Record<'LEAD' | 'ACCOUNT' | 'DEAL', string[]>>; writableRecords?: Partial<Record<'LEAD' | 'ACCOUNT' | 'DEAL', string[]>> } | null;
  organization: { id: string; name: string };
}

interface AuthState {
  me: Me | null;
  loading: boolean;
  /** 密码登录；启用两步验证时返回第二步的挑战 / password sign-in; returns the second-step challenge when two-step is on */
  signIn: (email: string, password: string) => Promise<{ challenge: string } | null>;
  /** 登录第二步：验证码或恢复码 / second sign-in step: a code or a recovery code */
  completeMfa: (challenge: string, code: string) => Promise<void>;
  signInDemo: (userId: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** 重新读取当前用户（如修改显示名称后）/ reload the current user (e.g. after renaming) */
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (STATIC_PREVIEW || !getToken()) {
      setMe(null);
      setLoading(false);
      return;
    }
    try {
      const next = await api<Me>('/api/auth/me');
      // 页面渲染前设置字段权限 / field rules are set before pages render
      setFieldAccess(next.fieldAccess);
      setMe(next);
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // 首次挂载时向服务端确认会话 / confirm the session with the server on mount
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    const onUnauthorized = () => setMe(null);
    window.addEventListener('yonlink:unauthorized', onUnauthorized);
    return () => window.removeEventListener('yonlink:unauthorized', onUnauthorized);
  }, [refresh]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      const res = await api<{ token?: string; mfaRequired?: boolean; challenge?: string }>('/api/auth/login', { method: 'POST', body: { email, password } });
      if (res.mfaRequired && res.challenge) return { challenge: res.challenge };
      setToken(res.token!);
      await refresh();
      return null;
    },
    [refresh],
  );

  const completeMfa = useCallback(
    async (challenge: string, code: string) => {
      const res = await api<{ token: string }>('/api/auth/mfa', { method: 'POST', body: { challenge, code } });
      setToken(res.token);
      await refresh();
    },
    [refresh],
  );

  const signInDemo = useCallback(
    async (userId: string) => {
      const res = await api<{ token: string }>('/api/auth/demo-login', { method: 'POST', body: { userId } });
      setToken(res.token);
      await refresh();
    },
    [refresh],
  );

  const signOut = useCallback(async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    setToken(null);
    setMe(null);
  }, []);

  return <AuthContext.Provider value={{ me, loading, signIn, completeMfa, signInDemo, signOut, refresh }}>{children}</AuthContext.Provider>;
}

/**
 * 读取登录状态。
 * Read the auth state.
 */
export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/**
 * 权限辅助（仅决定界面是否显示操作，真正的授权在服务端）。
 * Permission helpers (only decide what the UI shows; real authorization is server-side).
 */
export function usePermissions() {
  const { me } = useAuth();
  const can = (permission: string) => !!me?.permissions.includes(permission);
  return {
    can,
    /**
     * 能否编辑该记录：负责人是自己或下属，或（指定对象时）以读写方式共享给自己（共享规则按负责人，单条共享按记录，#82）。
     * Whether the record can be edited: owned by the user or a report, or (with an entity) shared read/write (sharing
     * rules by owner, manual shares by record, #82).
     */
    canEdit: (record: { ownerId: string | null; id?: string }, entity?: 'LEAD' | 'ACCOUNT' | 'DEAL') =>
      can('record.update.all') ||
      (can('record.update.own') &&
        ((!!record.ownerId && ((me?.access?.owners ?? [me?.id]).includes(record.ownerId) || (!!entity && !!me?.access?.writable[entity]?.includes(record.ownerId)))) ||
          (!!entity && !!record.id && !!me?.access?.writableRecords?.[entity]?.includes(record.id)))),
    canCreate: can('record.create'),
    canDelete: can('record.delete'),
    canAssign: can('owner.assign'),
    meId: me?.id ?? null,
    /** 当前角色（界面显示用）/ current role (for display decisions) */
    role: me?.role ?? null,
  };
}
