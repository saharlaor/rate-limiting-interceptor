import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { App } from './App';

it('renders an accessible dashboard landmark', () => {
  const html = renderToStaticMarkup(<App />);

  expect(html).toContain('<main aria-label="Rate limiting dashboard"');
});
