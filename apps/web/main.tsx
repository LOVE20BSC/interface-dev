import { createRoot } from 'react-dom/client';
import { QueryClientProvider, QueryClient } from '@tanstack/react-query';
import App from './App';
import { ReleaseBoundary } from './ui/Release';
import './styles.css';
const queries = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: true, retry: 1, staleTime: 5000 } },
});
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queries}>
    <ReleaseBoundary>
      <App />
    </ReleaseBoundary>
  </QueryClientProvider>,
);
