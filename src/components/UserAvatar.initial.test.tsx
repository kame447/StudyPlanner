import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { getUserAvatarText } from '../lib/userProfile';
import { UserAvatar } from './UserAvatar';

const user = { avatar: '', username: 'Alice', email: 'demo@example.test' };

it.each([
  ['  alice  ', 'A'],
  [' 高橋 ', '高'],
  ['𠮷田', '𠮷'],
  ['か\u3099く', 'か\u3099'],
  ['👩🏽‍💻しず', '👩🏽‍💻'],
  ['🇯🇵東京', '🇯🇵'],
])('renders the first whole character for %s without changing the full label', (username, initial) => {
  const html = renderToStaticMarkup(<UserAvatar user={{ ...user, username }} />);
  expect(html).toContain(`aria-label="${username.trim()}"`);
  expect(html).toContain(`>${initial}</div>`);
});

it('keeps explicit emoji and images instead of deriving an initial', () => {
  const emoji = renderToStaticMarkup(<UserAvatar user={{ ...user, avatar: ' 📚 ' }} small />);
  expect(emoji).toContain('>📚</div>');
  const image = renderToStaticMarkup(<UserAvatar user={{ ...user, avatar: 'data:image/png;base64,AA==' }} />);
  expect(image).toContain('<img');
  expect(image).toContain('alt="Aliceのプロフィール画像"');
});

it('uses the email and finally ? when there is no name', () => {
  expect(getUserAvatarText({ ...user, username: ' ' })).toBe('D');
  expect(getUserAvatarText({ ...user, username: ' ', email: '' })).toBe('?');
});

it('keeps supplementary characters intact even when Intl.Segmenter is unavailable', () => {
  vi.stubGlobal('Intl', { Segmenter: undefined });
  try {
    expect(getUserAvatarText({ ...user, username: '𠮷田' })).toBe('𠮷');
  } finally {
    vi.unstubAllGlobals();
  }
});
