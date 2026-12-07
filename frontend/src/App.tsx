import { MantineProvider } from '@mantine/core';
import { AuthScreen } from './features/auth/AuthScreen';

export function App() {
  return (
    <MantineProvider>
      <AuthScreen />
    </MantineProvider>
  );
}
