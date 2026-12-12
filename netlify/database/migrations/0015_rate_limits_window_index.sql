-- The hourly clean-up deletes finished windows by their start time.
CREATE INDEX rate_limits_window_idx ON rate_limits (window_start);
