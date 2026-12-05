import bcrypt from 'bcryptjs';
import { z } from 'zod';

export const usernameInput = z.string().trim().min(1).max(128).regex(/^[^\u0000]*$/u).transform(value => value.toLowerCase());
// bcrypt 只取前 72 字节，超长直接拒绝，不静默截断
export const passwordInput = z.string().min(1)
  .refine(value => Buffer.byteLength(value, 'utf8') <= 72, 'password must be at most 72 bytes');
export const newPasswordInput = passwordInput
  .refine(value => Array.from(value).length >= 12, 'password must contain at least 12 characters');

const cost = 12;
// 用户不存在时也跑一次比较，避免按响应时间区分用户名是否存在
export const dummyPasswordHash = bcrypt.hashSync('dummy-password', cost);

export function hashPassword(password: string) {
  return bcrypt.hash(password, cost);
}

export async function verifyPassword(password: string, passwordHash: string) {
  return bcrypt.compare(password, passwordHash);
}
