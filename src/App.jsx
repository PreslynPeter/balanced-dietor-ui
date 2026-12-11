import React, { useState, useEffect, useRef } from 'react';
import { supabase } from './supabaseClient';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

export default function App() {
  const [authLoading, setAuthLoading] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [user, setUser] = useState(null);
  const [session, setSession] = useState(null);
  const [authError, setAuthError] = useState(null);
  const [demoLoading, setDemoLoading] = useState(false);
  const [uiScale, setUiScale] = useState(1);

  // Render's free tier sleeps the backend when idle. We ping it on load and
  // show a progress bar until it answers (or until we give up waiting).
  const [backendReady, setBackendReady] = useState(false);
  const [wakeProgress, setWakeProgress] = useState(5);
  const [waitedLong, setWaitedLong] = useState(false);

  // Remembers which user we've already routed, so repeat auth events
  // (TOKEN_REFRESHED, tab refocus SIGNED_IN, etc.) don't reset the current view.
  const routedUserIdRef = useRef(null);

  // Views: 'login' | 'onboarding' | 'dashboard' | 'profile'
  const [currentView, setCurrentView] = useState('login');

  const [userProfile, setUserProfile] = useState(null);
  const [profileForm, setProfileForm] = useState({
    dob: '',
    gender: 'FEMALE',
    heightCm: '',
    weightKg: '',
    activityLevel: 'MODERATE',
    goal: 'MAINTAIN',
  });
  const [savingProfile, setSavingProfile] = useState(false);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [mealName, setMealName] = useState('Breakfast');
  const [rawFoodDescription, setRawFoodDescription] = useState('');
  const [loggingMeal, setLoggingMeal] = useState(false);

  const [meals, setMeals] = useState({
    Breakfast: { desc: 'Not logged yet', calories: null, protein: 0, fiber: 0, color: 'bg-amber-200' },
    Lunch: { desc: 'Not logged yet', calories: null, protein: 0, fiber: 0, color: 'bg-emerald-200' },
    Snack: { desc: 'Not logged yet', calories: null, protein: 0, fiber: 0, color: 'bg-pink-200' },
    Dinner: { desc: 'Not logged yet', calories: null, protein: 0, fiber: 0, color: 'bg-purple-200' },
  });

  // Automatically scale dashboard layout slightly on short or wide screens
  useEffect(() => {
    const updateScale = () => {
      const vh = window.innerHeight || 800;
      const vw = window.innerWidth || 1280;
      const heightRatio = vh / 720;
      const widthRatio = vw >= 768 ? 1.08 : 1;
      const clamped = Math.max(0.84, Math.min(1.12, Math.min(heightRatio, widthRatio)));
      setUiScale(Number(clamped.toFixed(2)));
    };

    updateScale();
    window.addEventListener('resize', updateScale);
    return () => window.removeEventListener('resize', updateScale);
  }, []);

  // Wake the Render backend: ping until it answers, easing a fake progress bar
  // toward 90%. Never blocks forever: after MAX_WAIT_MS we let the user in anyway.
  useEffect(() => {
    let cancelled = false;
    const MAX_WAIT_MS = 90000;
    const startedAt = Date.now();

    const progressTimer = setInterval(() => {
      setWakeProgress((p) => (p < 90 ? p + (90 - p) * 0.06 : p));
      if (Date.now() - startedAt > 4000) setWaitedLong(true);
    }, 500);

    const wake = async () => {
      while (!cancelled && Date.now() - startedAt < MAX_WAIT_MS) {
        try {
          const res = await fetch(`${API_BASE_URL}/api/public/health`, { cache: 'no-store' });
          if (res.ok) {
            // Spring is up; also wait for the Python AI worker to wake.
            const data = await res.json();
            if (data.ai === 'up') break;
          } else if (![502, 503, 504].includes(res.status)) {
            // 502/503/504 = Render proxy while Spring boots. Anything else
            // means Spring answered but the endpoint is missing/misconfigured: don't block.
            break;
          }
        } catch {
          // Network/CORS error while booting: keep waiting
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
      if (cancelled) return;
      setWakeProgress(100);
      setTimeout(() => !cancelled && setBackendReady(true), 300);
    };
    wake();

    return () => {
      cancelled = true;
      clearInterval(progressTimer);
    };
  }, []);

  const resetAuthState = () => {
    routedUserIdRef.current = null;
    setIsAuthenticated(false);
    setUser(null);
    setSession(null);
    setUserProfile(null);
    setCurrentView('login');
  };

  // Background sync with the Spring Boot backend (never touches Supabase,
  // so it is safe to fire from inside onAuthStateChange).
  const syncProfileFromBackend = async (activeSession) => {
    const storageKey = `balancedDietor_profile_${activeSession.user.id}`;
    try {
      const res = await fetch(`${API_BASE_URL}/api/users/me`, {
        headers: { Authorization: `Bearer ${activeSession.access_token}` },
      });
      if (res.ok) {
        const data = await res.json();
        if (data && (data.targetCalories || data.bmi)) {
          setUserProfile(data);
          localStorage.setItem(storageKey, JSON.stringify(data));
          // Only advance if the user is still on the entry screens
          setCurrentView((prev) => (prev === 'onboarding' || prev === 'login' ? 'dashboard' : prev));
        }
      }
    } catch (err) {
      console.warn('Backend /api/users/me unavailable, using local state:', err);
    }
  };

  const getLocalDateString = () => {
    const now = new Date();
    const offsetMs = now.getTimezoneOffset() * 60000;
    return new Date(now.getTime() - offsetMs).toISOString().slice(0, 10);
  };

  const fetchDailyLog = async (activeSession, targetDate = getLocalDateString()) => {
    if (!activeSession?.user?.id) return;

    try {
      const url = new URL(`${API_BASE_URL}/api/meals/daily-log`);
      url.searchParams.set('date', targetDate);

      const res = await fetch(url.toString(), {
        headers: activeSession.access_token
          ? { Authorization: `Bearer ${activeSession.access_token}` }
          : {},
      });

      if (res.status === 204 || res.status === 404 || !res.ok) return;

      const log = await res.json();
      const entries = Array.isArray(log?.mealEntries) ? log.mealEntries : [];

      setMeals((prev) => {
        const next = {
          Breakfast: { desc: 'Not logged yet', calories: null, protein: 0, fiber: 0, color: prev.Breakfast.color },
          Lunch: { desc: 'Not logged yet', calories: null, protein: 0, fiber: 0, color: prev.Lunch.color },
          Snack: { desc: 'Not logged yet', calories: null, protein: 0, fiber: 0, color: prev.Snack.color },
          Dinner: { desc: 'Not logged yet', calories: null, protein: 0, fiber: 0, color: prev.Dinner.color },
        };

        for (const item of entries) {
          const slot = item.mealName || item.mealSlot;
          if (slot && next[slot]) {
            next[slot] = {
              ...next[slot],
              desc: item.rawFoodDescription || item.mealDescription || item.desc || 'Logged',
              calories: item.calories != null ? Number(item.calories) : 0,
              protein: Number(item.protein ?? item.proteinGrams ?? 0),
              fiber: Number(item.fibre ?? item.fiber ?? item.fiberGrams ?? 0),
            };
          }
        }

        return next;
      });
    } catch (err) {
      console.warn('Could not fetch daily log:', err);
    }
  };

  const handleSessionFound = (activeSession) => {
    const authUser = activeSession.user;

    // Always keep the freshest session/token in state
    setIsAuthenticated(true);
    setUser(authUser);
    setSession(activeSession);
    setAuthError(null);
    setAuthLoading(false);

    // Clean the #access_token fragment out of the URL bar
    if (window.location.hash.includes('access_token')) {
      window.history.replaceState({}, document.title, window.location.pathname + window.location.search);
    }

    // Supabase fires several events for the same user. Only route once per user.
    if (routedUserIdRef.current === authUser.id) return;
    routedUserIdRef.current = authUser.id;

    const cached = localStorage.getItem(`balancedDietor_profile_${authUser.id}`);
    if (cached) {
      try {
        setUserProfile(JSON.parse(cached));
        setCurrentView('dashboard');
      } catch {
        setCurrentView('onboarding');
      }
    } else {
      setCurrentView('onboarding');
    }

    syncProfileFromBackend(activeSession);
    fetchDailyLog(activeSession);
  };

  useEffect(() => {
    let cancelled = false;

    const init = async () => {
      const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));

      // Surface OAuth errors returned by the provider instead of silently showing login
      const hashError = hashParams.get('error_description') || hashParams.get('error');
      if (hashError) setAuthError(hashError);

      // getSession() waits for supabase-js to finish parsing the URL hash
      const {
        data: { session: existing },
        error,
      } = await supabase.auth.getSession();
      if (error) console.error('getSession error:', error);

      let activeSession = existing;

      // Fallback: the hash has tokens but supabase-js didn't pick them up
      // (e.g. detectSessionInUrl: false in supabaseClient.js)
      if (!activeSession) {
        const accessToken = hashParams.get('access_token');
        const refreshToken = hashParams.get('refresh_token');
        if (accessToken && refreshToken) {
          const { data, error: setErr } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (setErr) {
            console.error('setSession error:', setErr);
            setAuthError(setErr.message);
          } else {
            activeSession = data.session;
          }
        }
      }

      if (cancelled) return;
      if (activeSession) {
        handleSessionFound(activeSession);
      } else {
        setAuthLoading(false);
      }
    };

    init();

    // Keep this callback synchronous: calling supabase.auth.* inside it can deadlock
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, newSession) => {
      if (newSession) {
        handleSessionFound(newSession);
      } else if (event === 'SIGNED_OUT') {
        resetAuthState();
        setAuthLoading(false);
      }
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLogin = async (provider = 'google') => {
    setAuthError(null);
    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo: window.location.origin },
    });
    if (error) {
      console.error('OAuth error:', error);
      setAuthError(error.message);
    }
  };

  // Demo login: signs in a throwaway Supabase email/password user so visitors
  // can try the app without a Google account. Never use a real account here:
  // VITE_ variables are baked into the public JS bundle.
  const DEMO_EMAIL = import.meta.env.VITE_DEMO_EMAIL;
  const DEMO_PASSWORD = import.meta.env.VITE_DEMO_PASSWORD;

  const handleDemoLogin = async () => {
    setAuthError(null);
    setDemoLoading(true);
    const { error } = await supabase.auth.signInWithPassword({
      email: DEMO_EMAIL,
      password: DEMO_PASSWORD,
    });
    if (error) {
      console.error('Demo login error:', error);
      setAuthError(error.message);
    }
    setDemoLoading(false);
    // On success, onAuthStateChange picks up the session and routes as usual.
  };

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    resetAuthState();
  };

  const handleProfileSubmit = async (e) => {
    e.preventDefault();
    setSavingProfile(true);

    const payload = {
      email: user?.email,
      fullName: user?.user_metadata?.full_name || 'Preslyn',
      dob: profileForm.dob,
      gender: profileForm.gender,
      height: Number(profileForm.heightCm),
      weight: Number(profileForm.weightKg),
      activityLevel: profileForm.activityLevel,
      goal: profileForm.goal,
    };

    try {
      const currentSession = session || (await supabase.auth.getSession()).data.session;
      const token = currentSession?.access_token;

      const res = await fetch(`${API_BASE_URL}/api/users/profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) throw new Error('Failed to save profile in Spring Boot');

      const backendData = await res.json();
      setUserProfile(backendData);

      if (user?.id) {
        localStorage.setItem(`balancedDietor_profile_${user.id}`, JSON.stringify(backendData));
      }

      setCurrentView('dashboard');
    } catch (err) {
      console.error('Error connecting to Spring Boot profile service:', err);
      setUserProfile(payload);
      if (user?.id) {
        localStorage.setItem(`balancedDietor_profile_${user.id}`, JSON.stringify(payload));
      }
      setCurrentView('dashboard');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleOpenModal = (slot) => {
    setMealName(slot);
    const currentDesc = meals[slot].desc;
    setRawFoodDescription(currentDesc !== 'Not logged yet' ? currentDesc : '');
    setIsModalOpen(true);
  };

  const handleDeleteMeal = () => {
    setMeals((prev) => ({
      ...prev,
      [mealName]: {
        desc: 'Not logged yet',
        calories: null,
        protein: 0,
        fiber: 0,
        color: prev[mealName].color,
      },
    }));
    setRawFoodDescription('');
    setIsModalOpen(false);
  };

  const handleLogMeal = async (e) => {
    e.preventDefault();
    setLoggingMeal(true);

    try {
      const currentSession = session || (await supabase.auth.getSession()).data.session;
      const token = currentSession?.access_token;

      const response = await fetch(`${API_BASE_URL}/api/meals`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          rawFoodDescription,
          mealName,
        }),
      });

      if (!response.ok) throw new Error('Failed to log meal');

      const data = await response.json();
      const entry = data?.mealEntry ?? data?.meal ?? data ?? {};

      setMeals((prev) => ({
        ...prev,
        [mealName]: {
          desc: rawFoodDescription,
          calories: Number(entry.calories ?? 0),
          protein: Number(entry.protein ?? entry.proteinGrams ?? 0),
          fiber: Number(entry.fiber ?? entry.fiberGrams ?? 0),
          color: prev[mealName].color,
        },
      }));

      setRawFoodDescription('');
      setIsModalOpen(false);
    } catch (err) {
      console.error('Error logging meal:', err);
      alert('Error connecting to Spring Boot backend. Check console.');
    } finally {
      setLoggingMeal(false);
    }
  };

  const goalCalories = userProfile?.targetCalories || 1800;
  const targetProtein = userProfile?.targetProtein || 110;
  const targetFiber = userProfile?.targetFiber || 30;
  const userBmi = userProfile?.bmi || '—';

  const totalCalories = Object.values(meals).reduce((sum, m) => sum + (Number(m.calories) || 0), 0);
  const totalProtein = Object.values(meals).reduce((sum, m) => sum + (Number(m.protein) || 0), 0);
  const totalFiber = Object.values(meals).reduce((sum, m) => sum + (Number(m.fiber) || 0), 0);

  const isOverGoal = totalCalories > goalCalories;
  const remainingCalories = Math.abs(goalCalories - totalCalories);
  const percentage = Math.min(Math.round((totalCalories / goalCalories) * 100), 100);
  const proteinPercentage = Math.min(Math.round((totalProtein / (targetProtein || 1)) * 100), 100);
  const fiberPercentage = Math.min(Math.round((totalFiber / (targetFiber || 1)) * 100), 100);

  if (authLoading || !backendReady) {
    return (
      <div className="min-h-dvh bg-[#FFF6ED] text-[#2D2745] flex flex-col items-center justify-center px-6">
        <div className="w-16 h-16 bg-[#FFE5D4] rounded-full flex items-center justify-center text-2xl animate-bounce mb-3">
          🔥
        </div>
        <p className="text-sm font-bold text-gray-500">Waking up Mochi...</p>

        <div className="w-full max-w-xs h-2.5 bg-[#FFE5D4] rounded-full overflow-hidden mt-4">
          <div
            className="h-full bg-[#2D2745] rounded-full transition-all duration-500 ease-out"
            style={{ width: `${wakeProgress}%` }}
          />
        </div>

        {waitedLong && !backendReady && (
          <p className="text-[11px] text-gray-400 mt-3 text-center max-w-xs">
            The server naps when idle, so the first load can take up to a minute.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="min-h-dvh w-full bg-[#FFF6ED] text-[#2D2745] font-sans py-3 px-4 flex flex-col justify-center items-center overflow-x-hidden select-none">
      <div
        style={{
          transform: `scale(${uiScale})`,
          transformOrigin: 'center center',
        }}
        className="w-full max-w-md transition-transform duration-150"
      >
        {/* Top Header */}
        <div className="px-1 flex justify-between items-center">
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight leading-tight truncate">
              {!isAuthenticated && 'My Account'}
              {isAuthenticated && currentView === 'onboarding' && 'Set Up Profile'}
              {isAuthenticated &&
                currentView === 'dashboard' &&
                `Hi, ${user?.user_metadata?.full_name?.split(' ')[0] || user?.email?.split('@')[0] || 'there'}!`}
              {isAuthenticated && currentView === 'profile' && 'My Account'}
            </h1>
            {isAuthenticated && currentView === 'dashboard' && (
              <p className="text-[11px] sm:text-xs text-gray-500 mt-0.5 truncate">
                {new Date().toLocaleDateString(undefined, {
                  weekday: 'long',
                  month: 'long',
                  day: 'numeric',
                  year: 'numeric',
                })}
              </p>
            )}
          </div>

          {isAuthenticated && userProfile && currentView === 'dashboard' && (
            <div className="flex items-center gap-1.5 shrink-0 ml-2">
              <button
                onClick={() => setCurrentView('dashboard')}
                className="bg-[#FFE5D4] px-3 py-1 rounded-full text-xs font-bold shadow-sm hover:bg-[#ffd6be] transition flex items-center gap-1"
              >
                <span>🏠</span>
                <span>Home</span>
              </button>
              <button
                onClick={() => setCurrentView('profile')}
                className="bg-white/80 px-3 py-1 rounded-full text-xs font-semibold shadow-sm hover:bg-white transition"
              >
                Profile
              </button>
            </div>
          )}

          {isAuthenticated && userProfile && currentView === 'profile' && (
            <button
              onClick={() => setCurrentView('dashboard')}
              className="bg-[#FFE5D4] px-3 py-1 rounded-full text-xs font-bold shadow-sm hover:bg-[#ffd6be] transition flex items-center gap-1 shrink-0 ml-2"
            >
              <span>🏠</span>
              <span>Home</span>
            </button>
          )}
        </div>

        {/* STEP 1: OAUTH LOGIN */}
        {!isAuthenticated && (
          <div className="mt-4">
            <div className="bg-white rounded-[32px] p-6 sm:p-8 shadow-sm flex flex-col items-center text-center">
              <div className="w-20 h-20 bg-[#FFE5D4] rounded-full flex items-center justify-center text-3xl mb-4 shadow-inner">
                🔥
              </div>
              <h2 className="text-2xl font-black text-[#2D2745]">Welcome to balancedDietor</h2>
              <p className="text-sm text-gray-500 mt-2 mb-6">
                Sign in with Google to start tracking with Mochi.
              </p>

              {authError && (
                <p className="w-full mb-4 p-3 bg-red-50 text-red-600 text-xs font-semibold rounded-2xl text-left">
                  {authError}
                </p>
              )}

              <div className="space-y-3 w-full">
                <button
                  onClick={() => handleLogin('google')}
                  className="w-full py-3.5 bg-[#2D2745] text-white font-bold rounded-2xl shadow-md hover:bg-[#3d345e] transition flex items-center justify-center gap-3 text-sm"
                >
                  <svg className="w-5 h-5" viewBox="0 0 24 24">
                    <path fill="currentColor" d="M21.35 11.1h-9.17v2.73h5.51c-.24 1.25-1 2.31-2.12 3.03v2.51h3.42c2-1.84 3.36-4.55 3.36-7.77 0-.75-.07-1.48-.2-2.5z" />
                    <path fill="currentColor" d="M12.18 21c2.97 0 5.46-.98 7.28-2.66l-3.42-2.51c-.98.66-2.23 1.06-3.86 1.06-2.96 0-5.47-2-6.37-4.69H2.2v2.59C4.01 18.52 7.82 21 12.18 21z" />
                    <path fill="currentColor" d="M5.81 12.2c-.23-.66-.36-1.37-.36-2.2s.13-1.54.36-2.2V5.21H2.2C1.43 6.74 1 8.31 1 10s.43 3.26 1.2 4.79l3.61-2.59z" />
                    <path fill="currentColor" d="M12.18 5.91c1.62 0 3.07.56 4.21 1.64l3.15-3.15C17.64 2.64 15.15 1.5 12.18 1.5 7.82 1.5 4.01 3.98 2.2 7.41l3.61 2.59c.9-2.69 3.41-4.09 6.37-4.09z" />
                  </svg>
                  Continue with Google
                </button>

                {DEMO_EMAIL && DEMO_PASSWORD && (
                  <button
                    onClick={handleDemoLogin}
                    disabled={demoLoading}
                    className="w-full py-3.5 bg-[#FFE5D4] text-[#2D2745] font-bold rounded-2xl hover:bg-[#ffd9c0] transition flex items-center justify-center gap-3 text-sm disabled:opacity-60"
                  >
                    <span>{demoLoading ? '🔥' : '🥗'}</span> {demoLoading ? 'Opening demo...' : 'Try the demo'}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* STEP 2: NEW USER ONBOARDING */}
        {isAuthenticated && currentView === 'onboarding' && (
          <div className="mt-3">
            <div className="bg-white rounded-[32px] p-5 sm:p-6 shadow-sm">
              <div className="flex items-center gap-3 mb-4">
                <div className="w-12 h-12 bg-[#FFE5D4] rounded-full flex items-center justify-center text-2xl shadow-inner">
                  🔥
                </div>
                <div>
                  <h2 className="text-lg font-black">Let’s personalize Mochi</h2>
                  <p className="text-xs text-gray-500">
                    Your Spring Boot service will calculate your BMI and daily targets.
                  </p>
                </div>
              </div>

              <form onSubmit={handleProfileSubmit} className="space-y-3.5">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-gray-400 mb-1">
                      Date of Birth
                    </label>
                    <input
                      type="date"
                      required
                      value={profileForm.dob}
                      onChange={(e) => setProfileForm({ ...profileForm, dob: e.target.value })}
                      className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-2xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF8A65]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-gray-400 mb-1">
                      Gender
                    </label>
                    <select
                      value={profileForm.gender}
                      onChange={(e) => setProfileForm({ ...profileForm, gender: e.target.value })}
                      className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-2xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF8A65]"
                    >
                      <option value="FEMALE">Female</option>
                      <option value="MALE">Male</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-gray-400 mb-1">
                      Height (cm)
                    </label>
                    <input
                      type="number"
                      min="100"
                      max="250"
                      step="0.1"
                      required
                      placeholder="e.g. 165"
                      value={profileForm.heightCm}
                      onChange={(e) => setProfileForm({ ...profileForm, heightCm: e.target.value })}
                      className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-2xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF8A65]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-gray-400 mb-1">
                      Weight (kg)
                    </label>
                    <input
                      type="number"
                      min="30"
                      max="300"
                      step="0.1"
                      required
                      placeholder="e.g. 60"
                      value={profileForm.weightKg}
                      onChange={(e) => setProfileForm({ ...profileForm, weightKg: e.target.value })}
                      className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-2xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF8A65]"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-gray-400 mb-1">
                    Activity Level
                  </label>
                  <select
                    value={profileForm.activityLevel}
                    onChange={(e) => setProfileForm({ ...profileForm, activityLevel: e.target.value })}
                    className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-2xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF8A65]"
                  >
                    <option value="SEDENTARY">Sedentary (desk job, light walking)</option>
                    <option value="LIGHT">Lightly Active (1–3 workouts/week)</option>
                    <option value="MODERATE">Moderately Active (3–5 workouts/week)</option>
                    <option value="ACTIVE">Very Active (6–7 workouts/week)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-gray-400 mb-1">
                    Wellness Goal
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { id: 'LOSE', label: 'Lose Fat' },
                      { id: 'MAINTAIN', label: 'Maintain' },
                      { id: 'GAIN', label: 'Build Muscle' },
                    ].map((item) => (
                      <button
                        type="button"
                        key={item.id}
                        onClick={() => setProfileForm({ ...profileForm, goal: item.id })}
                        className={`py-2.5 rounded-2xl text-xs font-bold border transition ${
                          profileForm.goal === item.id
                            ? 'bg-[#2D2745] text-white border-[#2D2745]'
                            : 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-orange-50'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={savingProfile}
                  className="w-full py-3 bg-[#2D2745] text-white font-bold rounded-2xl shadow-md hover:bg-[#3d345e] transition text-sm mt-2"
                >
                  {savingProfile ? 'Calculating via Spring Boot...' : 'Save & Open Mochi Dashboard →'}
                </button>
              </form>
            </div>
          </div>
        )}

        {/* STEP 3: AUTO-FITTING MOCHI DASHBOARD */}
        {isAuthenticated && currentView === 'dashboard' && (
          <div className="mt-2.5 space-y-2.5">
            {/* Mochi Card + Protein & Fiber Progress Bars */}
            <div className="bg-white rounded-3xl px-4 py-3 shadow-sm">
              <div className="flex items-center gap-3.5">
                <div className="relative w-24 h-24 flex items-center justify-center shrink-0">
                  <svg className="w-full h-full transform -rotate-90" viewBox="0 0 120 120">
                    <circle cx="60" cy="60" r="50" stroke="#FFE5D4" strokeWidth="10" fill="transparent" />
                    <circle
                      cx="60"
                      cy="60"
                      r="50"
                      stroke={isOverGoal ? '#EF4444' : '#FF8A65'}
                      strokeWidth="10"
                      fill="transparent"
                      strokeDasharray="314.16"
                      strokeDashoffset={314.16 - (314.16 * percentage) / 100}
                      strokeLinecap="round"
                      className="transition-all duration-700 ease-out"
                    />
                  </svg>

                  <div
                    className={`absolute w-14 h-14 ${
                      isOverGoal ? 'bg-red-200' : 'bg-[#FFD1B3]'
                    } rounded-full flex flex-col items-center justify-center shadow-inner transition-colors duration-500`}
                  >
                    <div className="flex gap-2 mb-1">
                      <div className="w-1.5 h-1.5 bg-[#2D2745] rounded-full"></div>
                      <div className="w-1.5 h-1.5 bg-[#2D2745] rounded-full"></div>
                    </div>
                    {isOverGoal ? (
                      <div className="w-2.5 h-1.5 border-t-2 border-[#2D2745] rounded-full mt-0.5"></div>
                    ) : (
                      <div className="w-2.5 h-1.5 border-b-2 border-[#2D2745] rounded-full"></div>
                    )}
                  </div>
                </div>

                <div className="min-w-0 flex-1">
                  <h2 className="text-lg font-black leading-snug">
                    {Math.round(totalCalories)} / {goalCalories}{' '}
                    <span className="text-xs font-bold text-gray-400">kcal</span>
                  </h2>
                  <p className={`text-xs font-medium ${isOverGoal ? 'text-red-500' : 'text-gray-500'}`}>
                    {isOverGoal
                      ? `${Math.round(remainingCalories)} kcal over goal. Mochi looks a bit full!`
                      : `${Math.round(remainingCalories)} left. Mochi is proud of you!`}
                  </p>
                </div>
              </div>

              {/* Protein & Fiber Progress Bars */}
              <div className="grid grid-cols-2 gap-3 mt-2.5 pt-2.5 border-t border-gray-100">
                <div>
                  <div className="flex justify-between text-[11px] font-bold mb-1">
                    <span>Protein</span>
                    <span className="text-gray-500">
                      {Math.round(totalProtein)}/{targetProtein}g
                    </span>
                  </div>
                  <div className="w-full h-2 bg-sky-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-sky-500 rounded-full transition-all duration-500"
                      style={{ width: `${proteinPercentage}%` }}
                    />
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-[11px] font-bold mb-1">
                    <span>Fiber</span>
                    <span className="text-gray-500">
                      {Math.round(totalFiber)}/{targetFiber}g
                    </span>
                  </div>
                  <div className="w-full h-2 bg-emerald-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 rounded-full transition-all duration-500"
                      style={{ width: `${fiberPercentage}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Single Dropdown + Food Input */}
            <form
              onSubmit={handleLogMeal}
              className="bg-white rounded-3xl px-3 py-2.5 shadow-sm flex items-center gap-2"
            >
              <select
                value={mealName}
                onChange={(e) => setMealName(e.target.value)}
                aria-label="Meal slot"
                className="py-2 px-2.5 bg-orange-50 border border-orange-100 rounded-2xl text-xs font-bold text-[#2D2745] focus:outline-none focus:ring-2 focus:ring-[#FF8A65]"
              >
                <option value="Breakfast">Breakfast</option>
                <option value="Lunch">Lunch</option>
                <option value="Snack">Snack</option>
                <option value="Dinner">Dinner</option>
              </select>

              <input
                type="text"
                required
                value={rawFoodDescription}
                onChange={(e) => setRawFoodDescription(e.target.value)}
                placeholder="e.g., french toast and 1 baked sweet potato"
                className="flex-1 min-w-0 py-2 px-3 bg-gray-50 border border-gray-200 rounded-2xl text-xs focus:outline-none focus:ring-2 focus:ring-[#FF8A65]"
              />

              <button
                type="submit"
                disabled={loggingMeal}
                className="py-2 px-3.5 bg-[#2D2745] text-white text-xs font-bold rounded-2xl hover:bg-[#3d345e] transition disabled:bg-gray-300 shrink-0"
              >
                {loggingMeal ? '...' : 'Log'}
              </button>
            </form>

            {/* Compact Meal Slots */}
            <div className="bg-white rounded-3xl px-3 py-1.5 shadow-sm divide-y divide-gray-100">
              {Object.entries(meals).map(([slot, data]) => (
                <div
                  key={slot}
                  onClick={() => handleOpenModal(slot)}
                  className="py-2 px-1 flex items-center justify-between cursor-pointer hover:bg-orange-50/60 rounded-xl transition"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-7 h-7 rounded-full ${data.color} flex items-center justify-center font-bold text-xs shrink-0`}
                    >
                      {slot[0]}
                    </span>
                    <div className="truncate">
                      <span className="font-bold text-xs">{slot}</span>
                      <span className="text-[11px] text-gray-400 ml-2">{data.desc}</span>
                    </div>
                  </div>
                  <span className="font-bold text-xs shrink-0 ml-2">
                    {data.calories !== null ? `${Math.round(data.calories)} kcal` : '+ add'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ACCOUNT & TARGETS VIEW */}
        {isAuthenticated && currentView === 'profile' && (
          <div className="mt-3">
            <div className="bg-white rounded-[32px] p-6 shadow-sm flex flex-col items-center text-center">
              <div className="w-16 h-16 bg-[#FFE5D4] rounded-full flex items-center justify-center text-2xl mb-3 shadow-inner">
                🔥
              </div>
              <h2 className="text-xl font-black text-[#2D2745]">
                {user?.user_metadata?.full_name || 'Preslyn'}
              </h2>
              <p className="text-xs text-gray-500 mt-0.5">{user?.email}</p>

              <div className="mt-4 p-4 bg-orange-50 rounded-2xl w-full text-left space-y-1.5">
                <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">Your Wellness Targets</p>
                <p className="text-xs font-semibold">BMI: {userBmi}</p>
                <p className="text-xs font-semibold">Daily Calorie Goal: {goalCalories} kcal</p>
                <p className="text-xs font-semibold">Daily Protein Target: {targetProtein} g</p>
                <p className="text-xs font-semibold">Daily Fiber Target: {targetFiber} g</p>
              </div>

              <button
                onClick={() => setCurrentView('onboarding')}
                className="mt-4 w-full py-3 bg-[#FFE5D4] text-[#2D2745] font-bold rounded-2xl hover:bg-[#ffd6be] transition text-xs"
              >
                Recalculate Profile & Targets
              </button>

              <button
                onClick={handleSignOut}
                className="mt-2.5 w-full py-3 bg-red-100 text-red-600 font-bold rounded-2xl hover:bg-red-200 transition text-xs"
              >
                Sign Out
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Meal Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-end sm:items-center justify-center p-4 z-50">
          <div className="bg-white w-full max-w-md rounded-t-[32px] sm:rounded-3xl p-6 shadow-xl">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-xl font-black">Log {mealName}</h3>
              <button
                onClick={() => setIsModalOpen(false)}
                className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center font-bold text-gray-500"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleLogMeal} className="space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-gray-400 mb-1">
                  What did you eat?
                </label>
                <textarea
                  value={rawFoodDescription}
                  onChange={(e) => setRawFoodDescription(e.target.value)}
                  placeholder="e.g., 2 idlis with sambar..."
                  className="w-full p-3 bg-gray-50 border border-gray-200 rounded-2xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF8A65]"
                  rows="3"
                  required
                />
              </div>

              <div className="flex gap-3">
                {meals[mealName].calories !== null && (
                  <button
                    type="button"
                    onClick={handleDeleteMeal}
                    className="w-1/3 py-3.5 bg-red-100 text-red-600 font-bold rounded-2xl hover:bg-red-200 transition"
                  >
                    Delete
                  </button>
                )}
                <button
                  type="submit"
                  disabled={loggingMeal}
                  className={`${
                    meals[mealName].calories !== null ? 'w-2/3' : 'w-full'
                  } py-3.5 bg-[#2D2745] text-white font-bold rounded-2xl shadow-md hover:bg-[#3d345e] transition disabled:bg-gray-300`}
                >
                  {loggingMeal ? 'Analyzing with AI...' : 'Save Meal'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}