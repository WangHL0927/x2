alter table board_cursor
  drop constraint board_cursor_host_check,
  add constraint board_cursor_host_check check (host in ('claude', 'codex', 'cursor'));
