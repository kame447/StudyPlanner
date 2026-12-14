import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { expect, it } from 'vitest';

const css = postcss.parse(readFileSync(new URL('./layout-contracts.css', import.meta.url), 'utf8'));

it('stops only vertical viewport overscroll when the ordinary planner shell is visible', () => {
  const selector = 'html:has(:where(.app-shell > .primary-bottom-nav))';
  const declarations: Record<string, string>[] = [];
  css.walkRules(selector, (rule) => {
    const values: Record<string, string> = {};
    rule.walkDecls((declaration) => {
      values[declaration.prop] = declaration.value;
      expect(declaration.important).toBeFalsy();
    });
    declarations.push(values);
  });
  // Keep document overflow and wheel/touch input intact; no horizontal policy
  // change and no restrictions on inner scroll owners or non-Planner screens.
  expect(declarations).toEqual([{ 'overscroll-behavior-y': 'var(--planner-viewport-overscroll-y, none)' }]);
});

it('lets a hidden retained planner restore the normal viewport policy without raising modal rule priority', () => {
  const declarations: Array<{ property: string; value: string }> = [];
  css.walkRules('html:has(.app-shell[hidden])', (rule) => {
    rule.walkDecls((declaration) => {
      declarations.push({ property: declaration.prop, value: declaration.value });
    });
  });
  expect(declarations).toEqual([{ property: '--planner-viewport-overscroll-y', value: 'auto' }]);
});
