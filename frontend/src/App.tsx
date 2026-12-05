import { MantineProvider } from '@mantine/core';

export function App() {
  return (
    <MantineProvider>
      <main aria-label="Rate limiting dashboard" />
    </MantineProvider>
  );
}
