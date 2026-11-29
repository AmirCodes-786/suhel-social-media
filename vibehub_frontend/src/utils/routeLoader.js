import { lazy } from 'react';
import { queryClient } from '../context/QueryProvider';
import { postsService, notificationsService, chatService, profilesService } from '../supabaseService';
import { perfMonitor } from './perfMonitor';

// Route module importers
export const routeImporters = {
  '/': () => import('../pages/Feed'),
  '/explore': () => import('../pages/Explore'),
  '/messages': () => import('../pages/Messages'),
  '/notifications': () => import('../pages/Notifications'),
  '/profile': () => import('../pages/Profile'),
  '/settings': () => import('../pages/Settings'),
  '/post': () => import('../pages/PostDetail'),
  '/login': () => import('../pages/Login'),
  '/signup': () => import('../pages/Signup'),
  '/forgot-password': () => import('../pages/ForgotPassword'),
};

const inFlightImports = new Map();
const loadedModules = new Map();

export const normalizeRouteKey = (path) => {
  if (!path) return '/';
  const cleanPath = path.split('?')[0].split('#')[0];
  if (cleanPath.startsWith('/profile/')) return '/profile';
  if (cleanPath.startsWith('/post/')) return '/post';
  return cleanPath;
};

/**
 * Check network quality & data-saving preferences before speculative prefetching.
 */
export const shouldPrefetch = () => {
  if (typeof navigator === 'undefined') return false;
  if (navigator.onLine === false) return false;

  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (conn) {
    if (conn.saveData) return false;
    if (conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g') return false;
  }
  return true;
};

/**
 * Shared, deduplicated route loader with immediate retry on transient chunk failure
 * (no arbitrary 1500ms delay).
 */
export const loadRouteModule = (routeKey) => {
  const key = normalizeRouteKey(routeKey);

  if (loadedModules.has(key)) {
    perfMonitor.recordChunk(key, 0, true);
    return Promise.resolve(loadedModules.get(key));
  }

  if (inFlightImports.has(key)) {
    return inFlightImports.get(key);
  }

  const importer = routeImporters[key];
  if (!importer) {
    return Promise.reject(new Error(`Unknown route key: ${key}`));
  }

  const start = performance.now();
  const promise = importer()
    .catch((firstErr) => {
      // Immediate single retry if online; avoids arbitrary 1500ms wait
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw firstErr;
      }
      return importer();
    })
    .then((mod) => {
      loadedModules.set(key, mod);
      perfMonitor.recordChunk(key, performance.now() - start, false);
      return mod;
    })
    .finally(() => {
      inFlightImports.delete(key);
    });

  inFlightImports.set(key, promise);
  return promise;
};

export const lazyRoute = (routeKey) => lazy(() => loadRouteModule(routeKey));

/**
 * Prefetch route JS chunk (used on hover, focus, touchstart, and idle).
 */
export const prefetchRouteChunk = (path) => {
  if (!path || !shouldPrefetch()) return Promise.resolve();
  const key = normalizeRouteKey(path);
  if (loadedModules.has(key) || !routeImporters[key]) return Promise.resolve();
  return loadRouteModule(key).catch(() => {});
};

/**
 * Intelligent route-specific TanStack Query data prefetching with user-scoped cache keys.
 */
export const prefetchRouteData = (path, userId, username = null, options = {}) => {
  const { isIdentityVerified = true } = options;
  if (!path || !userId || !isIdentityVerified || !shouldPrefetch()) return;
  const cleanPath = path.split('?')[0].split('#')[0];

  if (cleanPath === '/explore') {
    queryClient.prefetchQuery({
      queryKey: ['trending', userId],
      queryFn: () => postsService.getTrending(userId),
      staleTime: 60 * 1000,
    });
  } else if (cleanPath === '/notifications') {
    queryClient.prefetchQuery({
      queryKey: ['notifications', userId],
      queryFn: () => notificationsService.getNotifications(userId),
      staleTime: 30 * 1000,
    });
  } else if (cleanPath === '/messages') {
    queryClient.prefetchQuery({
      queryKey: ['conversations', userId],
      queryFn: () => chatService.getConversations(userId),
      staleTime: 30 * 1000,
    });
  } else if (cleanPath.startsWith('/profile/')) {
    const rawTarget = cleanPath.replace('/profile/', '');
    const isOwnAlias = rawTarget === 'me' || (username && rawTarget.toLowerCase() === username.toLowerCase());
    if (isOwnAlias) {
      queryClient.prefetchQuery({
        queryKey: ['profile', 'me', userId],
        queryFn: () => profilesService.getMyProfile(),
        staleTime: 60 * 1000,
      });
      queryClient.prefetchQuery({
        queryKey: ['profile-posts', userId, userId],
        queryFn: () => postsService.getUserPosts(userId, userId),
        staleTime: 60 * 1000,
      });
    } else if (rawTarget && rawTarget !== 'undefined' && rawTarget !== 'null') {
      queryClient.prefetchQuery({
        queryKey: ['profile', rawTarget, userId],
        queryFn: () => profilesService.getProfile(rawTarget, userId),
        staleTime: 60 * 1000,
      });
      queryClient.prefetchQuery({
        queryKey: ['profile-posts', rawTarget, userId],
        queryFn: () => postsService.getUserPosts(rawTarget, userId),
        staleTime: 60 * 1000,
      });
    }
  } else if (cleanPath.startsWith('/post/')) {
    const postId = cleanPath.replace('/post/', '');
    if (postId) {
      queryClient.prefetchQuery({
        queryKey: ['post', postId, userId],
        queryFn: () => postsService.getPost(postId, userId),
        staleTime: 60 * 1000,
      });
    }
  }
};

export const prefetchRoute = (path, userId = null, username = null, options = {}) => {
  prefetchRouteChunk(path);
  if (userId && options.isIdentityVerified !== false) {
    prefetchRouteData(path, userId, username, options);
  }
};

/**
 * Adaptive background route preloading during browser idle time after critical content loads.
 */
let idlePreloadScheduled = false;
export const scheduleIdleRoutePreload = (currentPath = '/') => {
  if (idlePreloadScheduled || !shouldPrefetch()) return;
  idlePreloadScheduled = true;

  const currentKey = normalizeRouteKey(currentPath);
  const candidates = ['/explore', '/messages', '/notifications', '/profile', '/settings'].filter(
    (k) => k !== currentKey && !loadedModules.has(k)
  );

  let idx = 0;
  const runNext = () => {
    if (idx >= candidates.length || !shouldPrefetch()) return;
    const nextKey = candidates[idx++];
    prefetchRouteChunk(nextKey).finally(() => {
      if (idx < candidates.length) {
        if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
          window.requestIdleCallback(runNext, { timeout: 3000 });
        } else {
          setTimeout(runNext, 600);
        }
      }
    });
  };

  if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
    window.requestIdleCallback(runNext, { timeout: 2500 });
  } else {
    setTimeout(runNext, 1200);
  }
};
