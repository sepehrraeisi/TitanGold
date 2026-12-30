import React, { useState, useEffect } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Dashboard from './components/Dashboard.tsx';
import Login from './components/Login.tsx';
import { LanguageProvider } from './context/LanguageContext.tsx';
import { AppProvider, useAppContext } from './context/AppContext.tsx';
import { checkSession, login } from './services/api.ts';
import { loginWithBackend, checkSessionStorage, logoutUser, getAuthToken } from './services/api-auth.ts';
import LoadingScreen from './components/LoadingScreen.tsx';
import ErrorBoundary from './components/ErrorBoundary.tsx';
import { PreferencesMigrationManager } from './components/PreferencesMigration.tsx';
import { FavoritesMigrationManager } from './components/FavoritesMigration.tsx';
import type { User } from './types.ts';
import { database } from './services/database.ts';

const AppContent: React.FC = () => {
  const { user, setUser, theme } = useAppContext();
  const [isLoading, setIsLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    // Initialize database
    database.init().catch(console.error);
  }, []);

  useEffect(() => {
    // Standard theme switching by toggling a class on the root element
    if (theme === 'light') {
      document.documentElement.classList.remove('dark');
      document.documentElement.classList.add('light');
    } else {
      document.documentElement.classList.remove('light');
      document.documentElement.classList.add('dark');
    }
  }, [theme]);

  useEffect(() => {
    const validateSession = async () => {
      // Try to check session from backend token
      const sessionUser = await checkSessionStorage();
      if (sessionUser) {
        console.log('✅ Session restored:', sessionUser);
        setUser(sessionUser);
      } else {
        console.log('⚠️ No session found');

        // Development fallback: Auto-login with mock user in dev mode
        // This helps during frontend development when backend is not available
        const mockLoginEnabled =
          import.meta.env.DEV &&
          import.meta.env.VITE_DISABLE_DEV_LOGIN_FALLBACK !== 'true';
        if (mockLoginEnabled && window.location.search.includes('dev-login')) {
          console.warn('🔧 Development mode: Auto-login enabled via ?dev-login');
          const mockUser: User = {
            id: 'dev-user-auto',
            name: 'Development User',
            email: 'dev@local.dev',
            username: 'dev',
            role: 'Viewer' as const,
          };
          setUser(mockUser);
        }
      }
      setIsLoading(false);
    };
    validateSession();
  }, [setUser]);

  useEffect(() => {
    const handleAuthExpired = () => {
      const token = getAuthToken();
      void logoutUser().finally(() => {
        const current = getAuthToken();
        if (!current || current === token) {
          setUser(null);
        }
      });
    };

    window.addEventListener('titan_auth_expired', handleAuthExpired);
    return () => window.removeEventListener('titan_auth_expired', handleAuthExpired);
  }, [setUser]);

  const handleLogin = async (username: string, pass: string) => {
    setAuthError(null);
    console.log('🔐 Attempting login with backend API...');

    // Use real backend API for login
    const loggedInUser = await loginWithBackend(username, pass);

    if (loggedInUser) {
      console.log('✅ Login successful, user:', loggedInUser);
      setUser(loggedInUser);
    } else {
      const devLoginFallbackEnabled =
        import.meta.env.DEV &&
        import.meta.env.VITE_DISABLE_DEV_LOGIN_FALLBACK !== 'true';

      // Development fallback: only when explicitly allowed (never in CI login E2E)
      if (devLoginFallbackEnabled) {
        console.warn('⚠️ Backend login failed, using development fallback');
        console.warn('💡 This is a temporary development mode. Backend connection is required in production.');

        // Create a mock user for development without fabricating Admin authority
        const mockUser: User = {
          id: 'dev-user-' + Date.now(),
          name: username || 'Development User',
          email: `${username}@dev.local`,
          username: username || 'dev',
          role: 'Viewer' as const,
        };

        console.log('✅ Development mode: Mock user created', mockUser);
        setUser(mockUser);
      } else {
        console.error('❌ Login failed');
        setAuthError('invalid_credentials');
      }
    }
  };

  const handleLogout = () => {
    console.log('👋 Logging out...');
    const token = getAuthToken();
    void logoutUser().finally(() => {
      const current = getAuthToken();
      if (!current || current === token) {
        setUser(null);
      }
    });
  };

  if (isLoading) {
    return <LoadingScreen />;
  }

  return (
    <div className="min-h-screen">
      {user ? (
        <PreferencesMigrationManager>
          <FavoritesMigrationManager>
            <Dashboard onLogout={handleLogout} />
          </FavoritesMigrationManager>
        </PreferencesMigrationManager>
      ) : (
        <Login onLogin={handleLogin} errorKey={authError} />
      )}
    </div>
  );
};


const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000,
      refetchOnWindowFocus: true,
      retry: 1,
    },
  },
});

const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <LanguageProvider>
          <AppProvider>
            <AppContent />
          </AppProvider>
        </LanguageProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
};

export default App;