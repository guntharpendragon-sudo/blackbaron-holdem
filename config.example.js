// BlackBaron Hold'em — client configuration (example)
//
// Copy this file to `config.js` in the repository root and fill in the two
// values from your Supabase project: Dashboard -> Project Settings -> API.
//
//   supabaseUrl     Project URL, e.g. "https://abcdefghijkl.supabase.co"
//   supabaseAnonKey The "anon" / publishable key from the same page.
//
// The anon key is PUBLIC by design: it ships to every browser and merely
// identifies the project. It is safe to commit config.js (GitHub Pages needs
// it present to serve a connected site) because Row Level Security — not
// key secrecy — is what protects the data. See supabase/migrations/0001_init.sql.
//
// NEVER put the service_role key here or anywhere else in this repository.
// It bypasses Row Level Security completely and belongs only in the Edge
// Function's server-side environment (Supabase injects it automatically).
//
// Leaving the values empty runs the client in offline/demo mode with no
// backend connection.

window.BB_CONFIG = {
  supabaseUrl: "",
  supabaseAnonKey: "",
};
