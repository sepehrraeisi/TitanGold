// Backend API Configuration
// Use relative path to leverage Nginx proxy and avoid Mixed Content errors
const BACKEND_API_URL = '/api';

export interface User {
  id: string;
  name: string;
  email: string;
  username: string;
  role: 'Admin' | 'Trader' | 'Viewer';
}

/**
 * Login user using real backend API
 */
export const loginWithBackend = async (username: string, password: string): Promise<User | null> => {
  try {
    console.log('🔐 Login attempt:', { username, passLength: password.length });
    
    // Call real backend API
    const response = await fetch(`${BACKEND_API_URL}/v1/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ 
        username: username.trim(), 
        password: password 
      }),
    });

    console.log('📡 Backend response status:', response.status);

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      console.error('❌ Login failed:', errorData);
      return null;
    }

    const data = await response.json();
    console.log('✅ Login successful:', { username: data.user?.username });

    const backendUser = data.user;
    const token = data.token;

    if (!token || !backendUser?.id) {
      console.error('❌ Login response missing token or user');
      return null;
    }

    // Map backend role to frontend role
    const roleMap: { [key: string]: 'Admin' | 'Trader' | 'Viewer' } = {
      'admin': 'Admin',
      'trader': 'Trader',
      'user': 'Trader',
      'viewer': 'Viewer',
    };

    const userToStore: User = {
      id: backendUser.id,
      name: backendUser.full_name || backendUser.username,
      email: backendUser.email,
      username: backendUser.username,
      role: roleMap[backendUser.role] || 'Viewer',
    };

    // Store token and user in sessionStorage and localStorage
    sessionStorage.setItem('titan_token', token);
    sessionStorage.setItem('titan_user', JSON.stringify(userToStore));
    localStorage.setItem('titan_token', token);
    localStorage.setItem('titan_user', JSON.stringify(userToStore));

    console.log('💾 User and token stored:', userToStore);

    return userToStore;
  } catch (error) {
    console.error('💥 Login error:', error);
    return null;
  }
};

/**
 * Register new user using real backend API
 */
export const registerWithBackend = async (
  email: string,
  username: string,
  password: string,
  full_name: string
): Promise<User | null> => {
  try {
    console.log('📝 Register attempt:', { email, username, full_name });
    
    const response = await fetch(`${BACKEND_API_URL}/v1/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ 
        email: email.trim(),
        username: username.trim(),
        password: password,
        full_name: full_name.trim(),
      }),
    });

    console.log('📡 Backend response status:', response.status);

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      console.error('❌ Registration failed:', errorData);
      return null;
    }

    const data = await response.json();
    console.log('✅ Registration successful:', data);

    // Extract user data from backend response
    const backendUser = data.user;
    const token = data.token;

    // Map backend role to frontend role
    const roleMap: { [key: string]: 'Admin' | 'Trader' | 'Viewer' } = {
      'admin': 'Admin',
      'trader': 'Trader',
      'user': 'Trader',
      'viewer': 'Viewer',
    };

    const userToStore: User = {
      id: backendUser.id,
      name: backendUser.full_name || backendUser.username,
      email: backendUser.email,
      username: backendUser.username,
      role: roleMap[backendUser.role] || 'Viewer',
    };

    // Store token and user in sessionStorage and localStorage
    sessionStorage.setItem('titan_token', token);
    sessionStorage.setItem('titan_user', JSON.stringify(userToStore));
    localStorage.setItem('titan_token', token);
    localStorage.setItem('titan_user', JSON.stringify(userToStore));

    console.log('💾 User and token stored:', userToStore);

    return userToStore;
  } catch (error) {
    console.error('💥 Registration error:', error);
    return null;
  }
};

const ROLE_MAP: { [key: string]: 'Admin' | 'Trader' | 'Viewer' } = {
  admin: 'Admin',
  trader: 'Trader',
  user: 'Trader',
  viewer: 'Viewer',
};

function clearStoredSession(): void {
  sessionStorage.removeItem('titan_token');
  sessionStorage.removeItem('titan_user');
  localStorage.removeItem('titan_token');
  localStorage.removeItem('titan_user');
}

function storedToken(): string | null {
  return sessionStorage.getItem('titan_token') || localStorage.getItem('titan_token');
}

async function restoreBackendValidatedSession(): Promise<User | null> {
  const token = storedToken();
  if (!token || token.startsWith('dev-token-')) {
    clearStoredSession();
    return null;
  }
  try {
    const me = await fetch(`${BACKEND_API_URL}/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!me.ok) {
      clearStoredSession();
      return null;
    }
    const session = await fetch(`${BACKEND_API_URL}/v1/tecp/observation`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (session.status === 401) {
      clearStoredSession();
      return null;
    }
    const backendUser = await me.json();
    if (!backendUser?.id) {
      clearStoredSession();
      return null;
    }
    const userToStore: User = {
      id: backendUser.id,
      name: backendUser.full_name || backendUser.username,
      email: backendUser.email,
      username: backendUser.username,
      role: ROLE_MAP[backendUser.role] || 'Viewer',
    };
    sessionStorage.setItem('titan_user', JSON.stringify(userToStore));
    localStorage.setItem('titan_user', JSON.stringify(userToStore));
    sessionStorage.setItem('titan_token', token);
    localStorage.setItem('titan_token', token);
    return userToStore;
  } catch {
    clearStoredSession();
    return null;
  }
}

/**
 * Restore a session only after backend token and live session validation.
 */
export const checkSessionStorage = async (): Promise<User | null> => {
  return restoreBackendValidatedSession();
};

/**
 * Logout user: revoke the presented server session, then clear client storage
 * even if the network call fails.
 */
export const logoutUser = async (): Promise<void> => {
  const token = storedToken();
  try {
    if (token && !token.startsWith('dev-token-')) {
      await fetch(`${BACKEND_API_URL}/v1/auth/logout`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
    }
  } catch {
    // Client storage must still be cleared if logout cannot reach the server.
  } finally {
    // Bind cleanup to the captured token so a later login cannot be wiped.
    if (storedToken() === token || storedToken() == null) {
      clearStoredSession();
    }
  }
};

/**
 * Get stored authentication token
 */
export const getAuthToken = (): string | null => {
  return sessionStorage.getItem('titan_token') || localStorage.getItem('titan_token');
};

/**
 * Make authenticated API request
 */
export const authenticatedFetch = async (endpoint: string, options: RequestInit = {}): Promise<Response> => {
  const token = getAuthToken();
  
  const headers: HeadersInit = {
    'Content-Type': 'application/json',
    ...options.headers,
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  return fetch(`${BACKEND_API_URL}${endpoint}`, {
    ...options,
    headers,
  });
};

/**
 * Fetch all users from backend (Admin only)
 */
export const fetchAllUsers = async (): Promise<any[]> => {
  try {
    const response = await authenticatedFetch('/users');
    
    if (!response.ok) {
      console.error('❌ Failed to fetch users:', response.status);
      return [];
    }

    const data = await response.json();
    console.log('✅ Fetched users:', data);
    
    return data.users || [];
  } catch (error) {
    console.error('💥 Error fetching users:', error);
    return [];
  }
};

/**
 * Get system settings (public endpoint)
 */
export const getSystemSettings = async (): Promise<any> => {
  try {
    const response = await fetch(`${BACKEND_API_URL}/settings`);
    
    if (!response.ok) {
      console.error('❌ Failed to fetch settings:', response.status);
      return null;
    }

    const data = await response.json();
    console.log('✅ Fetched settings:', data);
    
    return data.settings || {};
  } catch (error) {
    console.error('💥 Error fetching settings:', error);
    return null;
  }
};

/**
 * Get a specific setting value
 */
export const getSetting = async (key: string): Promise<any> => {
  try {
    const response = await fetch(`${BACKEND_API_URL}/settings/${key}`);
    
    if (!response.ok) {
      console.error(`❌ Failed to fetch setting ${key}:`, response.status);
      return null;
    }

    const data = await response.json();
    console.log(`✅ Fetched setting ${key}:`, data.value);
    
    return data.value;
  } catch (error) {
    console.error(`💥 Error fetching setting ${key}:`, error);
    return null;
  }
};

/**
 * Update a setting (Admin only)
 */
export const updateSetting = async (key: string, value: any, description?: string): Promise<boolean> => {
  try {
    const response = await authenticatedFetch(`/settings/${key}`, {
      method: 'PUT',
      body: JSON.stringify({ value, description }),
    });
    
    if (!response.ok) {
      console.error(`❌ Failed to update setting ${key}:`, response.status);
      return false;
    }

    const data = await response.json();
    console.log(`✅ Updated setting ${key}:`, data);
    
    return true;
  } catch (error) {
    console.error(`💥 Error updating setting ${key}:`, error);
    return false;
  }
};
