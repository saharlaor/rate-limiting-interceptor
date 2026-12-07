import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { App } from './App';

it('renders a main landmark while checking the browser session', () => {
  const html = renderToStaticMarkup(<App />);

  expect(html).toContain('<main');
  expect(html).toContain('Checking your session');
});
