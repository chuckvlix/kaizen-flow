//! Validated Supabase project configuration (no silent localhost fallback).

use kaizen_app::AppError;

/// Validated Supabase project URL and publishable/anon API key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SupabaseConfig {
    pub project_url: String,
    pub api_key: String,
}

impl SupabaseConfig {
    /// Trims and validates `project_url` (`http://` or `https://`) and `api_key`.
    pub fn new(project_url: &str, api_key: &str) -> Result<Self, AppError> {
        let trimmed_url = project_url.trim().trim_end_matches('/');
        if trimmed_url.is_empty() {
            return Err(AppError::Sync(
                "missing Supabase project_url configuration".to_owned(),
            ));
        }
        if !trimmed_url.starts_with("https://") && !trimmed_url.starts_with("http://") {
            return Err(AppError::Sync(format!(
                "Supabase project_url must start with http:// or https://: {trimmed_url}"
            )));
        }
        let trimmed_key = api_key.trim();
        if trimmed_key.is_empty() {
            return Err(AppError::Sync(
                "missing Supabase api_key configuration".to_owned(),
            ));
        }
        Ok(Self {
            project_url: trimmed_url.to_owned(),
            api_key: trimmed_key.to_owned(),
        })
    }

    pub fn rest_url(&self, path_and_query: &str) -> String {
        format!("{}/rest/v1/{path_and_query}", self.project_url)
    }

    pub fn auth_url(&self, path_and_query: &str) -> String {
        format!("{}/auth/v1/{path_and_query}", self.project_url)
    }
}
