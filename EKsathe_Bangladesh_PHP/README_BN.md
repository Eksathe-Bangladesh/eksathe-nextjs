# EKsathe Bangladesh — PHP + MySQL Version

This version is built by adding a PHP and MySQL backend while keeping the exact same HTML/CSS design, navigation, and core portal sections from the previous Frontend Only ZIP.

## Requirements
- XAMPP (Apache + MySQL)
- PHP 8.0+ (PDO MySQL enabled)
- Browser (Chrome / Edge)

## Setup
1. Extract the ZIP.
2. Place the `EKsathe_Bangladesh_PHP` folder inside `C:\xampp\htdocs\`.
3. Start Apache and MySQL from the XAMPP Control Panel.
4. Open `http://localhost/phpmyadmin` in your browser.
5. Import the project's `database.sql` file from the Import tab. This will create the `eksathe_bangladesh_v2` database and sample data.
6. Update database host, name, username, and password in `config.php` if needed (default XAMPP: root, blank password).
7. Open `http://localhost/EKsathe_Bangladesh_PHP/`.

## Sections Retained from Previous Frontend
- Home / Career Portal landing page and job search
- Job category, job listing, filter, and job details
- Company directory
- Education / Courses & Training
- Tuition opportunities
- Freelancing projects
- Job seeker dashboard
- Employer dashboard & Post a Job
- Login / Registration
- Responsive layout and previous CSS styling

## PHP + Database Features
- User registration, password hashing, and login/logout
- Role selection (job seeker, employer, tutor, freelancer)
- Job listing from MySQL, keyword/location/category filtering
- Job details and authenticated job application
- Saved jobs
- Employer job posting and viewing own posted jobs
- Course listing and enrollment
- Application and saved-job counts on the dashboard

## Project Structure
```
EKsathe_Bangladesh_PHP/
├── index.php
├── config.php
├── database.sql
├── README_BN.md
├── includes/
│   ├── header.php
│   └── footer.php
└── assets/
    ├── css/style.css
    └── js/app.js
```

## Notes
- Jobs, courses, tuition, and freelance entries contain sample/demo data; these are not real vacancies or verified listings.
- CV upload, online payment, messaging, interview scheduling, and full HR applicant tracking are not yet included in this starter version.
- No admin role is seeded; an admin cannot be created via registration.
- Before production deployment, CSRF protection, stricter validation, upload security, rate limiting, and admin moderation should be added.


## Important: This Fixed Version
This version uses a new database named `eksathe_bangladesh_v2` so it does not conflict with any previous incomplete/different schema. Import `database.sql` once in phpMyAdmin. The Company page in `index.php` now fetches company names from the `jobs` table; both Tuition and Freelancing use the `opportunities` table.

**Extract the new ZIP and replace the old `EKsathe_Bangladesh_PHP` folder in `C:\xampp\htdocs\` (rename the old folder as a backup).** `config.php` has the database name set to `eksathe_bangladesh_v2`. Then import `database.sql` in phpMyAdmin and open `http://localhost/EKsathe_Bangladesh_PHP/`.
