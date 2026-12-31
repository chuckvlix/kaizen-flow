//! Pure proleptic Gregorian calendar, ISO week, time formatting, and clock math.

use crate::types::DomainError;

/// Milliseconds per calendar day.
pub const MS_PER_DAY: i64 = 86_400_000;
/// Milliseconds per minute.
pub const MS_PER_MINUTE: i64 = 60_000;

/// Validated calendar date in the proleptic Gregorian calendar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct CivilDate {
    pub year: i32,
    pub month: u8,
    pub day: u8,
}

/// Local calendar date and minute of day derived from UTC epoch milliseconds and offset.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalClockInfo {
    pub date_key: String,
    pub minute_of_day: i32,
}

/// Howard Hinnant's `days_from_civil`: days since Unix epoch (`1970-01-01 = 0`).
fn days_from_civil(year: i32, month: u8, day: u8) -> i64 {
    let y = i64::from(year) - if month <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y - era * 400; // [0, 399]
    let m = i64::from(month);
    let d = i64::from(day);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1; // [0, 365]
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy; // [0, 146096]
    era * 146_097 + doe - 719_468
}

/// Howard Hinnant's `civil_from_days`: converts days since Unix epoch to [`CivilDate`].
fn civil_from_days(z: i64) -> CivilDate {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097; // [0, 146096]
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = mp + if mp < 10 { 3 } else { -9 }; // [1, 12]
    let year = y + if m <= 2 { 1 } else { 0 };
    CivilDate {
        year: year as i32,
        month: m as u8,
        day: d as u8,
    }
}

/// Strictly parses `YYYY-MM-DD` and rejects nonexistent calendar dates (e.g. `2026-02-29`).
pub fn parse_date_key(raw: &str) -> Result<CivilDate, DomainError> {
    let bytes = raw.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return Err(DomainError::InvalidDateKey(raw.to_owned()));
    }
    let parse_digits = |slice: &[u8]| -> Option<u32> {
        let mut acc = 0u32;
        for &b in slice {
            if !b.is_ascii_digit() {
                return None;
            }
            acc = acc * 10 + u32::from(b - b'0');
        }
        Some(acc)
    };
    let year = parse_digits(&bytes[0..4])
        .ok_or_else(|| DomainError::InvalidDateKey(raw.to_owned()))? as i32;
    let month =
        parse_digits(&bytes[5..7]).ok_or_else(|| DomainError::InvalidDateKey(raw.to_owned()))?;
    let day =
        parse_digits(&bytes[8..10]).ok_or_else(|| DomainError::InvalidDateKey(raw.to_owned()))?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return Err(DomainError::InvalidDateKey(raw.to_owned()));
    }
    let month_u8 = month as u8;
    let day_u8 = day as u8;
    let round_trip = civil_from_days(days_from_civil(year, month_u8, day_u8));
    if round_trip.year != year || round_trip.month != month_u8 || round_trip.day != day_u8 {
        return Err(DomainError::InvalidDateKey(raw.to_owned()));
    }
    Ok(CivilDate {
        year,
        month: month_u8,
        day: day_u8,
    })
}

/// Formats a [`CivilDate`] as zero-padded `YYYY-MM-DD`.
pub fn format_date_key(date: CivilDate) -> String {
    format!("{:04}-{:02}-{:02}", date.year, date.month, date.day)
}

/// Formats a UTC epoch millisecond timestamp as `YYYY-MM-DD`.
pub fn format_date_key_from_epoch_ms(epoch_ms: i64) -> String {
    let days = epoch_ms.div_euclid(MS_PER_DAY);
    format_date_key(civil_from_days(days))
}

/// Returns the weekday number matching JavaScript `Date.getUTCDay()`: `0 = Sun .. 6 = Sat`.
pub fn get_weekday(date_key: &str) -> Result<u8, DomainError> {
    let date = parse_date_key(date_key)?;
    let days = days_from_civil(date.year, date.month, date.day);
    // 1970-01-01 was Thursday (4).
    Ok((days + 4).rem_euclid(7) as u8)
}

/// Shifts a `YYYY-MM-DD` date key by `delta_days`.
pub fn add_days(date_key: &str, delta_days: i32) -> Result<String, DomainError> {
    let date = parse_date_key(date_key)?;
    let days = days_from_civil(date.year, date.month, date.day) + i64::from(delta_days);
    Ok(format_date_key(civil_from_days(days)))
}

/// Returns the Monday date key starting the ISO week that contains `date_key`.
pub fn get_iso_week_start(date_key: &str) -> Result<String, DomainError> {
    let weekday = i32::from(get_weekday(date_key)?);
    let offset_from_monday = (weekday + 6) % 7;
    add_days(date_key, -offset_from_monday)
}

/// Returns all 7 `YYYY-MM-DD` date keys (Monday through Sunday) for the ISO week containing `date_key`.
pub fn get_iso_week_dates(date_key: &str) -> Result<[String; 7], DomainError> {
    let start = get_iso_week_start(date_key)?;
    let mut out = Vec::with_capacity(7);
    for i in 0..7 {
        out.push(add_days(&start, i)?);
    }
    Ok(out.try_into().expect("always 7 days"))
}

/// Formats a minute-of-day clamped to `[0, 1440]` as `"HH:MM"` (`1440` -> `"24:00"`).
pub fn format_minute(minute: i32) -> String {
    let clamped = minute.clamp(0, 1440);
    let hours = clamped / 60;
    let mins = clamped % 60;
    format!("{hours:02}:{mins:02}")
}

/// Returns the non-negative duration in minutes between `start` and `end`.
pub const fn block_duration_minutes(start: i32, end: i32) -> i32 {
    let diff = end - start;
    if diff > 0 { diff } else { 0 }
}

/// Normalizes an optional date key (`None`/blank -> `Ok(None)`, valid -> `Ok(Some(trimmed))`).
pub fn normalize_optional_date_key(raw: Option<&str>) -> Result<Option<String>, DomainError> {
    let Some(s) = raw else {
        return Ok(None);
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let date = parse_date_key(trimmed)?;
    Ok(Some(format_date_key(date)))
}

/// Derives the user's local `YYYY-MM-DD` and minute-of-day (`0..=1439`) from UTC epoch ms and offset minutes.
pub fn local_clock_info(epoch_ms: i64, utc_offset_minutes: i32) -> LocalClockInfo {
    let shifted = epoch_ms + i64::from(utc_offset_minutes) * MS_PER_MINUTE;
    let days = shifted.div_euclid(MS_PER_DAY);
    let ms_of_day = shifted.rem_euclid(MS_PER_DAY);
    LocalClockInfo {
        date_key: format_date_key(civil_from_days(days)),
        minute_of_day: (ms_of_day / MS_PER_MINUTE) as i32,
    }
}

/// Parses `"H:MM"` / `"HH:MM"` accepting `00:00..=23:59` and `24:00` (`1440`).
pub fn parse_time_text(raw: &str) -> Result<i32, DomainError> {
    let trimmed = raw.trim();
    let Some((h_str, m_str)) = trimmed.split_once(':') else {
        return Err(DomainError::InvalidTimeText(raw.to_owned()));
    };
    if !(1..=2).contains(&h_str.len())
        || m_str.len() != 2
        || !h_str.bytes().all(|b| b.is_ascii_digit())
        || !m_str.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(DomainError::InvalidTimeText(raw.to_owned()));
    }
    let hours: i32 = h_str
        .parse()
        .map_err(|_| DomainError::InvalidTimeText(raw.to_owned()))?;
    let mins: i32 = m_str
        .parse()
        .map_err(|_| DomainError::InvalidTimeText(raw.to_owned()))?;
    if hours == 24 && mins == 0 {
        return Ok(1440);
    }
    if !(0..=23).contains(&hours) || !(0..=59).contains(&mins) {
        return Err(DomainError::InvalidTimeText(raw.to_owned()));
    }
    Ok(hours * 60 + mins)
}

/// Parses a shutdown boundary time rejecting `>= 1440` (`00:00..=23:59` only).
pub fn parse_shutdown_minute(raw: &str) -> Result<i32, DomainError> {
    let min = parse_time_text(raw)?;
    if min >= 1440 {
        return Err(DomainError::InvalidShutdownMinute(min));
    }
    Ok(min)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_strict_dates_and_leap_years() {
        assert_eq!(
            parse_date_key("2024-02-29").unwrap(),
            CivilDate {
                year: 2024,
                month: 2,
                day: 29
            }
        );
        assert!(parse_date_key("2026-02-29").is_err());
        assert!(parse_date_key("2026-02-30").is_err());
        assert!(parse_date_key("2026-13-01").is_err());
        assert!(parse_date_key("2026-1-01").is_err());
        assert_eq!(normalize_optional_date_key(Some("   ")).unwrap(), None);
        assert_eq!(
            normalize_optional_date_key(Some(" 2026-12-31 ")).unwrap(),
            Some("2026-12-31".to_owned())
        );
    }

    #[test]
    fn computes_weekdays_and_iso_weeks() {
        // 2026-12-27 is Sunday, 2026-12-28 is Monday
        assert_eq!(get_weekday("2026-12-27").unwrap(), 0);
        assert_eq!(get_weekday("2026-12-28").unwrap(), 1);
        assert_eq!(get_iso_week_start("2026-12-27").unwrap(), "2026-12-21");
        assert_eq!(get_iso_week_start("2026-12-28").unwrap(), "2026-12-28");
        let week = get_iso_week_dates("2026-12-27").unwrap();
        assert_eq!(week[0], "2026-12-21");
        assert_eq!(week[6], "2026-12-27");
        assert_eq!(add_days("2026-12-31", 1).unwrap(), "2027-01-01");
    }

    #[test]
    fn formats_and_parses_minutes_and_local_clock() {
        assert_eq!(format_minute(-5), "00:00");
        assert_eq!(format_minute(510), "08:30");
        assert_eq!(format_minute(1440), "24:00");
        assert_eq!(format_minute(1500), "24:00");
        assert_eq!(block_duration_minutes(510, 630), 120);
        assert_eq!(block_duration_minutes(630, 510), 0);

        assert_eq!(parse_time_text("8:05").unwrap(), 485);
        assert_eq!(parse_time_text("24:00").unwrap(), 1440);
        assert!(parse_time_text("24:01").is_err());
        assert!(parse_shutdown_minute("24:00").is_err());
        assert_eq!(parse_shutdown_minute("19:00").unwrap(), 1140);

        // 2026-12-31T01:30:00Z with UTC-4 (-240 min) -> 2026-12-30 21:30
        let epoch_days = days_from_civil(2026, 12, 31);
        let epoch_ms = epoch_days * MS_PER_DAY + 90 * MS_PER_MINUTE;
        let info = local_clock_info(epoch_ms, -240);
        assert_eq!(info.date_key, "2026-12-30");
        assert_eq!(info.minute_of_day, 21 * 60 + 30);
    }
}
