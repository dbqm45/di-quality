# Changelog

Notable changes, newest first. Entries are written by `npm run release` from Conventional Commits (RELEASING.md).

## [0.2.4] - 2027-01-01

### Added

- **server:** add operator command deleting a suite organization (#20)

## [0.2.3] - 2027-01-01

### Fixed

- **contract:** pin the suite contract 0.48.0 (#19)

## [0.2.2] - 2026-12-31

### Added

- **trust:** show test trust and test case pages (#17)

## [0.2.1] - 2026-12-31

### Added

- **trust:** keep test case results and mark known flaky tests (#16)

## [0.2.0] - 2026-12-25

### Breaking

- **api:** make a person's sign-in work in one organization (#14)

## [0.1.10] - 2026-12-25

### Added

- **web:** read criteria with an organization's own definition token (#13)

## [0.1.9] - 2026-12-24

### Fixed

- **model:** ask each organization's gateway token with its own scope (#12)

## [0.1.8] - 2026-12-24

### Added

- work in one organization at a time and switch in the top bar (#11)

## [0.1.7] - 2026-12-24

### Fixed

- keep request addresses and database values out of the log (#10)

## [0.1.6] - 2026-12-18

### Added

- **api:** give qa the organization's model connection (#7)

## [0.1.5] - 2026-12-14

### Added

- **api:** accept runs from a person signed in with qa login (#6)

## [0.1.4] - 2026-12-14

### Added

- **web:** guide a new organization to its first run (#5)

## [0.1.3] - 2026-12-14

### Added

- **web:** show a story's criteria and results per environment (#4)

## [0.1.2] - 2026-12-14

### Added

- show runs, their test cases and the sandboxed report (#3)

## [0.1.1] - 2026-12-14

### Added

- take test runs from qa with project upload tokens (#2)

## [0.1.0] - 2026-12-14

### Added

- sign people in through the suite and show DI Quality's shell: the sign-in page, the projects page of each
  organization where the person holds a DI Quality role, the suite's app switcher and look (step Q1 of
  `docs/plan-quality-service.pl.md` in dbqm45/qa-platform); the service starts from di-service-template 0.1.5
