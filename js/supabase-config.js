// 仅填写公开的 Project URL 与 Publishable Key；禁止填写 service_role 或数据库密码。
window.CSDC_SUPABASE_URL = "https://qqjrxqrerzjglidaydsn.supabase.co";
window.CSDC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_tc9cMtfRW9AEV_J8CzfHiQ_uSsYMTi0";

// Shared singleton client across all CSDC scripts to prevent duplicate GoTrueClient instances.
window.getCSDCSupabaseClient = function () {
  if (window.__csdcSupabaseClient) return window.__csdcSupabaseClient;
  const url = window.CSDC_SUPABASE_URL;
  const key = window.CSDC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key || !window.supabase || typeof window.supabase.createClient !== 'function') {
    return null;
  }
  window.__csdcSupabaseClient = window.supabase.createClient(url, key);
  return window.__csdcSupabaseClient;
};
