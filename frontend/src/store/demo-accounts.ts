import { passwordDigest } from '../lib';
import { ApiError } from '../services/api';
import type { DemoAccount, DemoUser } from '../types';
import { normalizeSignupUsername, normalizeUsername, USERNAME_RULES } from '../username';

/**
 * 서버 없이 돌리는 데모 모드의 계정(브라우저 localStorage에 저장).
 * 서버 로그인(SERVER_AUTH)일 때는 쓰지 않는다.
 */
export const DEMO_ACCOUNTS_KEY = 'moment.accounts.v1';
const DEMO_USERNAME = 'demo';
const DEMO_EMAIL = 'demo@moment.studio';

function availableDemoUsername(value: string, accounts: DemoAccount[]) {
  const username = normalizeSignupUsername(value);
  if (!username) throw new ApiError(400, 'INVALID_USERNAME', USERNAME_RULES);
  if (username === DEMO_USERNAME || accounts.some(account => account.username === username)) {
    throw new ApiError(409, 'USERNAME_EXISTS', '이미 사용 중인 아이디예요.');
  }
  return username;
}

function demoProfile({ id, name, email, username }: DemoAccount): DemoUser {
  return { id, name, email, username, guest: false };
}

function readAccounts(): DemoAccount[] {
  try { const raw = localStorage.getItem(DEMO_ACCOUNTS_KEY); return raw ? JSON.parse(raw) as DemoAccount[] : []; } catch { return []; }
}

/** 데모 로그인. 기본 데모 계정 또는 이 브라우저에서 가입한 계정을 확인한다. */
export async function demoLogin(username: string, password: string): Promise<DemoUser> {
  const normalized = normalizeUsername(username);
  if (normalized === DEMO_USERNAME && password === 'moment2026') {
    return { id: 'demo', name: '권준한', email: DEMO_EMAIL, username: DEMO_USERNAME, guest: false };
  }
  const account = normalized ? readAccounts().find(item => item.username === normalized) : undefined;
  if (!account || await passwordDigest(password, account.salt) !== account.passwordHash) throw new Error('아이디 또는 비밀번호를 확인해 주세요.');
  return demoProfile(account);
}

/** 데모 가입. 비밀번호는 무작위 salt와 함께 해시로만 저장한다. */
export async function demoSignup(name: string, email: string, username: string, password: string): Promise<DemoUser> {
  const address = email.trim().toLowerCase();
  const salt = crypto.randomUUID();
  const passwordHash = await passwordDigest(password, salt);
  const accounts = readAccounts();
  const normalized = availableDemoUsername(username, accounts);
  if (address === DEMO_EMAIL || accounts.some(account => account.email === address)) {
    throw new ApiError(409, 'EMAIL_EXISTS', '이미 등록된 데모 이메일이에요.');
  }
  const account = { id: crypto.randomUUID(), name: name.trim(), email: address, username: normalized, salt, passwordHash };
  localStorage.setItem(DEMO_ACCOUNTS_KEY, JSON.stringify([...accounts, account]));
  return demoProfile(account);
}
