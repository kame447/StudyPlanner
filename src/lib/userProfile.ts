/// <reference lib="es2022.intl" />

import type { User } from '../types/domain';
import { isImageAvatar } from './avatarImage';

export const AVATAR_OPTIONS = ['📚', '✏️', '🧠', '🌱', '🚀', '☕', '🦉', '🌙'] as const;

export function getUserDisplayName(user: Pick<User, 'username' | 'email'>): string {
  return user.username.trim() || user.email;
}

let avatarSegmenter: Intl.Segmenter | undefined;

function getAvatarInitial(displayName: string): string | undefined {
  if (typeof Intl.Segmenter === 'function') {
    avatarSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    return avatarSegmenter.segment(displayName).containing(0)?.segment;
  }

  // 未対応の環境でも、サロゲートペアを分断せずに先頭のコードポイントを使う。
  return displayName[Symbol.iterator]().next().value;
}

export function getUserAvatarText(user: Pick<User, 'avatar' | 'username' | 'email'>): string {
  const avatar = user.avatar.trim();

  if (avatar && !isImageAvatar(avatar)) {
    return avatar;
  }

  const displayName = getUserDisplayName(user).trim();
  return getAvatarInitial(displayName)?.toUpperCase() ?? '?';
}
