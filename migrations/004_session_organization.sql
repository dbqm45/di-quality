-- Step 4 of docs/plan-wielodostepnosc.md: the organization a person with roles in several works in now, chosen in the
-- top bar. Empty in a session from before this column (and in one written by 0.1.7 or older after a rollback): the
-- first of its organizations by name, as before, so nobody is signed out.
ALTER TABLE sessions ADD COLUMN organization text;
