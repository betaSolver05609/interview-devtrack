/**
 * Company-wise SQL interview problems, rewritten from the SQL_Interviews_Practice repo.
 *
 * Every `setup` and `solution` (and each alternative) is executed by
 * scripts/build-database-data.mjs with SQLite, the engine behind the codewithsql playground,
 * and the solution's actual result is published as the expected output. Alternatives must
 * return the same rows as the main solution or the build fails.
 *
 * The originals were written for SQL Server; `notes` call out what changed and why.
 */

// --------------------------------------------------------------- shared setups

const MAKEMYTRIP_SETUP = `
CREATE TABLE user_table (user_id TEXT PRIMARY KEY, segment TEXT);
INSERT INTO user_table VALUES
 ('u1','s1'),('u2','s1'),('u3','s1'),
 ('u4','s2'),('u5','s2'),
 ('u6','s3'),('u7','s3'),('u8','s3'),('u9','s3'),('u10','s3');

CREATE TABLE booking_table (
  booking_id TEXT PRIMARY KEY,
  booking_date DATE,
  user_id TEXT REFERENCES user_table(user_id),
  line_of_business TEXT            -- 'Flight' or 'Hotel'
);
INSERT INTO booking_table VALUES
 ('b1','2022-03-23','u1','Flight'),('b2','2022-03-27','u2','Flight'),
 ('b3','2022-03-28','u1','Hotel'), ('b4','2022-03-31','u4','Flight'),
 ('b5','2022-04-02','u1','Hotel'), ('b6','2022-04-02','u2','Flight'),
 ('b7','2022-04-06','u5','Flight'),('b8','2022-04-06','u6','Hotel'),
 ('b9','2022-04-06','u2','Flight'),('b10','2022-04-10','u1','Flight'),
 ('b11','2022-04-12','u4','Flight'),('b12','2022-04-16','u1','Flight'),
 ('b13','2022-04-19','u2','Flight'),('b14','2022-04-20','u5','Hotel'),
 ('b15','2022-04-22','u6','Flight'),('b16','2022-04-26','u4','Hotel'),
 ('b17','2022-04-28','u2','Hotel'), ('b18','2022-04-30','u1','Hotel'),
 ('b19','2022-05-04','u4','Hotel'), ('b20','2022-05-06','u1','Flight');
`;

const SPOTIFY_SETUP = `
CREATE TABLE activity (
  user_id TEXT,
  event_name TEXT,        -- 'app-installed' or 'app-purchase'
  event_date DATE,
  country TEXT
);
INSERT INTO activity VALUES
 ('1','app-installed','2022-01-01','India'), ('1','app-purchase','2022-01-02','India'),
 ('2','app-installed','2022-01-01','USA'),
 ('3','app-installed','2022-01-01','USA'),   ('3','app-purchase','2022-01-03','USA'),
 ('4','app-installed','2022-01-03','India'), ('4','app-purchase','2022-01-03','India'),
 ('5','app-installed','2022-01-03','SL'),    ('5','app-purchase','2022-01-03','SL'),
 ('6','app-installed','2022-01-04','Pakistan'), ('6','app-purchase','2022-01-04','Pakistan');
`;

const SPOTIFY_CONTEXT =
  'Spotify tracks two app events per user: `app-installed` and `app-purchase` ' +
  '(buying a premium plan), with the user\'s country. Each user installs once and purchases at most once.';

const MAKEMYTRIP_CONTEXT =
  'MakeMyTrip stores users (each in a marketing `segment`) and their bookings. ' +
  'Every booking is either a `Flight` or a `Hotel`. Some users have never booked.';

// --------------------------------------------------------------- questions

export default [
  // ------------------------------------------------------------ Accenture
  {
    id: 'accenture-case-insensitive-emails',
    company: 'Accenture',
    title: 'De-duplicate emails that differ only in letter case',
    level: 'Medium',
    topics: ['Window functions', 'String functions', 'De-duplication'],
    problem: `The \`employees_a\` table has email addresses that are duplicates **if you ignore letter case**: \`jo.da@abc.com\` and \`JO.DA@ABC.COM\` are the same mailbox.

Return **one row per email address (case-insensitive)**:
- If an address appears in more than one casing, keep the **all-lowercase** version.
- If several employees share exactly the same address, keep the **lowest \`employee_id\`**.

Return \`employee_id, employee_name, email_id\`, ordered by \`employee_id\`.`,
    setup: `
CREATE TABLE employees_a (employee_id INT, employee_name TEXT, email_id TEXT);
INSERT INTO employees_a VALUES
 (101,'Liam Alton','li.al@abc.com'),
 (102,'Josh Day','jo.da@abc.com'),
 (103,'Sean Mann','se.ma@abc.com'),
 (104,'Evan Blake','ev.bl@abc.com'),
 (105,'Toby Scott','jo.da@abc.com'),
 (106,'Anjali Chouhan','JO.DA@ABC.COM'),
 (107,'Ankit Bansal','AN.BA@ABC.COM');`,
    hints: [
      'Group the duplicates with `PARTITION BY LOWER(email_id)`.',
      'Rank inside each group so a lowercase address comes first, then the smallest id: `ORDER BY (email_id = LOWER(email_id)) DESC, employee_id`.',
    ],
    solution: `
WITH ranked AS (
  SELECT *,
         ROW_NUMBER() OVER (
           PARTITION BY LOWER(email_id)
           ORDER BY CASE WHEN email_id = LOWER(email_id) THEN 0 ELSE 1 END,
                    employee_id
         ) AS rn
  FROM employees_a
)
SELECT employee_id, employee_name, email_id
FROM ranked
WHERE rn = 1
ORDER BY employee_id;`,
    explanation: `\`LOWER(email_id)\` puts all casings of an address in one partition. Inside it, the \`CASE\` sorts the lowercase version first, and \`employee_id\` breaks ties between identical addresses. \`ROW_NUMBER()\` (not \`RANK()\`) guarantees exactly one row per address. \`AN.BA@ABC.COM\` has only one casing, so it's kept as-is.`,
    notes: `The original used SQL Server's case-sensitive collation (\`COLLATE SQL_Latin1_General_CP1_CS_AS\`) and \`ASCII()\` with \`RANK()\`, which kept both 102 and 105. SQLite compares text case-sensitively by default (\`=\`), and \`LOWER()\` handles the grouping, so no collation change is needed.`,
  },

  // ------------------------------------------------------------ Airbnb
  {
    id: 'airbnb-room-type-searches',
    company: 'Airbnb',
    title: 'Most searched room types (comma-separated filter column)',
    level: 'Medium',
    topics: ['String splitting', 'Recursive CTE', 'Aggregation'],
    problem: `Each row in \`airbnb_searches\` is one search. \`filter_room_types\` holds the room-type filters the user ticked, as a **comma-separated list** (e.g. \`'entire home,private room'\`).

Count how many searches included each room type: a search with two types counts once for **each** type. Return \`room_type, no_of_searches\`, sorted by \`no_of_searches\` descending, then \`room_type\`.`,
    setup: `
CREATE TABLE airbnb_searches (user_id INT, date_searched DATE, filter_room_types TEXT);
INSERT INTO airbnb_searches VALUES
 (1,'2022-01-01','entire home,private room'),
 (2,'2022-01-02','entire home,shared room'),
 (3,'2022-01-02','private room,shared room'),
 (4,'2022-01-03','private room');`,
    hints: [
      'First turn each comma-separated list into one row per room type, then `GROUP BY`.',
      'SQLite has no `STRING_SPLIT`: use a recursive CTE that peels off the text before each comma with `INSTR` and `SUBSTR`.',
    ],
    solution: `
WITH RECURSIVE split(room_type, rest) AS (
  SELECT '', filter_room_types || ',' FROM airbnb_searches
  UNION ALL
  SELECT SUBSTR(rest, 1, INSTR(rest, ',') - 1),
         SUBSTR(rest, INSTR(rest, ',') + 1)
  FROM split
  WHERE rest <> ''
)
SELECT room_type, COUNT(*) AS no_of_searches
FROM split
WHERE room_type <> ''
GROUP BY room_type
ORDER BY no_of_searches DESC, room_type;`,
    explanation: `Appending a trailing comma makes every element end with \`,\`. Each recursive step takes the text up to the first comma as one \`room_type\` and keeps the remainder in \`rest\`, until \`rest\` is empty. The seed row has an empty \`room_type\`, which is filtered out before counting.`,
    alternatives: [
      {
        title: 'JSON trick: turn the list into a JSON array and use json_each',
        sql: `
SELECT j.value AS room_type, COUNT(*) AS no_of_searches
FROM airbnb_searches s,
     json_each('["' || REPLACE(s.filter_room_types, ',', '","') || '"]') AS j
GROUP BY j.value
ORDER BY no_of_searches DESC, room_type;`,
      },
    ],
    notes: `The original used SQL Server's \`CROSS APPLY STRING_SPLIT(filter_room_types, ',')\`. Equivalents: PostgreSQL \`unnest(string_to_array(col, ','))\` or \`regexp_split_to_table\`; MySQL needs \`JSON_TABLE\` or a numbers table. Interviewers often follow up with: "Why is storing a comma-separated list a schema smell?" (It violates first normal form; use a \`search_room_types\` child table.)`,
  },

  // ------------------------------------------------------------ Amazon
  {
    id: 'amazon-people-inside-hospital',
    company: 'Amazon',
    title: 'Who is currently inside the hospital?',
    level: 'Medium',
    topics: ['Conditional aggregation', 'GROUP BY / HAVING'],
    problem: `The \`hospital\` table logs badge swipes: each row is an employee going \`'in'\` or \`'out'\` at a timestamp. An employee is **inside** if their **most recent** swipe is \`'in'\`. (Some employees have only an \`'in'\`, others only an \`'out'\`.)

Return the \`emp_id\` of everyone currently inside, ordered by \`emp_id\`. *Follow-up the interviewer will ask:* how many people are inside? (Wrap it in \`COUNT(*)\`.)`,
    setup: `
CREATE TABLE hospital (emp_id INT, action TEXT, time DATETIME);
INSERT INTO hospital VALUES
 (1,'in','2019-12-22 09:00:00'), (1,'out','2019-12-22 09:15:00'),
 (2,'in','2019-12-22 09:00:00'), (2,'out','2019-12-22 09:15:00'), (2,'in','2019-12-22 09:30:00'),
 (3,'out','2019-12-22 09:00:00'),(3,'in','2019-12-22 09:15:00'),
 (3,'out','2019-12-22 09:30:00'),(3,'in','2019-12-22 09:45:00'),
 (4,'in','2019-12-22 09:45:00'),
 (5,'out','2019-12-22 09:40:00');`,
    hints: [
      'For each employee you need two facts: their latest `in` time and their latest `out` time.',
      '`MAX(CASE WHEN action = \'in\' THEN time END)` gets the first; remember an employee may have no `out` at all (NULL).',
    ],
    solution: `
SELECT emp_id
FROM hospital
GROUP BY emp_id
HAVING MAX(CASE WHEN action = 'in'  THEN time END) >
       COALESCE(MAX(CASE WHEN action = 'out' THEN time END), '')
ORDER BY emp_id;`,
    explanation: `Conditional aggregation gives each employee's latest in and latest out. They're inside when the latest in is later than the latest out. \`COALESCE(..., '')\` treats "never went out" as earlier than any time. Employee 5 (only an out) has a NULL latest in, so the comparison is NULL and they're excluded, which is correct.`,
    alternatives: [
      {
        title: 'Latest swipe per employee with ROW_NUMBER',
        sql: `
WITH latest AS (
  SELECT emp_id, action,
         ROW_NUMBER() OVER (PARTITION BY emp_id ORDER BY time DESC) AS rn
  FROM hospital
)
SELECT emp_id FROM latest
WHERE rn = 1 AND action = 'in'
ORDER BY emp_id;`,
      },
    ],
    notes: `The original showed three approaches (CASE + HAVING, two CTEs + LEFT JOIN, and comparing the overall latest time with the latest in-time). All are valid. The \`ROW_NUMBER\` version reads most naturally: "the last thing you did was walk in".`,
  },

  // ------------------------------------------------------------ American Express
  {
    id: 'amex-pages-liked-by-friends',
    company: 'American Express',
    title: 'Pages your friends like that you don\'t (recommendations)',
    level: 'Medium',
    topics: ['Joins', 'Anti-join', 'NOT EXISTS'],
    problem: `\`friends(user_id, friend_id)\` lists friendships (each direction is its own row). \`likes(user_id, page_id)\` lists pages each user liked.

For every user, find pages that **at least one of their friends likes** but **the user hasn't liked yet**. Return distinct \`user_id, page_id\`, ordered by both.`,
    setup: `
CREATE TABLE friends (user_id INT, friend_id INT);
INSERT INTO friends VALUES (1,2),(1,3),(1,4),(2,1),(3,1),(3,4),(4,1),(4,3);

CREATE TABLE likes (user_id INT, page_id TEXT);
INSERT INTO likes VALUES (1,'A'),(1,'B'),(1,'C'),(2,'A'),(3,'B'),(3,'C'),(4,'B');`,
    hints: [
      'Join `friends` to `likes` on `friend_id` to get "pages my friends like".',
      'Remove the ones the user already likes: an anti-join (`NOT EXISTS` or `LEFT JOIN ... IS NULL`).',
    ],
    solution: `
SELECT DISTINCT f.user_id, fl.page_id
FROM friends f
JOIN likes fl ON fl.user_id = f.friend_id
WHERE NOT EXISTS (
  SELECT 1 FROM likes ul
  WHERE ul.user_id = f.user_id AND ul.page_id = fl.page_id
)
ORDER BY f.user_id, fl.page_id;`,
    explanation: `The join produces every (user, page liked by a friend) pair. \`NOT EXISTS\` drops the pairs where the user already likes the page. \`DISTINCT\` is needed because two friends can like the same page. User 1 gets nothing, since they already like A, B and C.`,
    alternatives: [
      {
        title: 'LEFT JOIN anti-join',
        sql: `
SELECT DISTINCT f.user_id, fl.page_id
FROM friends f
JOIN likes fl ON fl.user_id = f.friend_id
LEFT JOIN likes ul ON ul.user_id = f.user_id AND ul.page_id = fl.page_id
WHERE ul.user_id IS NULL
ORDER BY f.user_id, fl.page_id;`,
      },
    ],
    notes: `The original's third solution compared \`CONCAT(user_id, page_id)\` strings with \`NOT IN\`. Avoid that: concatenation can collide (user 1 + page "12" vs user 11 + page "2"), and \`NOT IN\` returns nothing if the subquery yields a NULL. \`NOT EXISTS\` is the safe default.`,
  },

  // ------------------------------------------------------------ Angel One
  {
    id: 'angelone-busiest-route',
    company: 'Angel One',
    title: 'Busiest route, counting both legs of round trips',
    level: 'Medium',
    topics: ['UNION ALL', 'Aggregation', 'LIMIT'],
    problem: `Each row in \`tickets\` is a batch of tickets sold for a route. \`oneway_round\` is \`'O'\` (one way) or \`'R'\` (round trip). A **round-trip** ticket from DEL→BOM also means the passenger flies **BOM→DEL**, so it counts towards both directions. Direction matters: DEL→BOM is a different route from BOM→DEL.

Find the busiest route: return \`origin, destination, total_tickets\` for the route with the highest total.`,
    setup: `
CREATE TABLE tickets (
  airline_number TEXT, origin TEXT, destination TEXT,
  oneway_round TEXT, ticket_count INT
);
INSERT INTO tickets VALUES
 ('DEF456','BOM','DEL','O',150), ('GHI789','DEL','BOM','R',50),
 ('JKL012','BOM','DEL','R',75),  ('MNO345','DEL','NYC','O',200),
 ('PQR678','NYC','DEL','O',180), ('STU901','NYC','DEL','R',60),
 ('ABC123','DEL','BOM','O',100), ('VWX234','DEL','NYC','R',90);`,
    hints: [
      'Add the return leg of every round trip as an extra row with origin and destination swapped (`UNION ALL`).',
      'Then `GROUP BY origin, destination`, sum, and take the top one.',
    ],
    solution: `
WITH legs AS (
  SELECT origin, destination, ticket_count FROM tickets
  UNION ALL
  SELECT destination, origin, ticket_count FROM tickets WHERE oneway_round = 'R'
)
SELECT origin, destination, SUM(ticket_count) AS total_tickets
FROM legs
GROUP BY origin, destination
ORDER BY total_tickets DESC
LIMIT 1;`,
    explanation: `\`UNION ALL\` (not \`UNION\`, which would drop identical rows) adds the return leg of each round trip. DEL→NYC gets 200 one-way + 90 round trip + 60 from NYC→DEL round-trip returns = 350.`,
    notes: `The original used SQL Server's \`SELECT TOP 1\`. SQLite, PostgreSQL and MySQL use \`LIMIT 1\`. Follow-up: if two routes tie, \`LIMIT 1\` picks one arbitrarily; use \`RANK() OVER (ORDER BY SUM(...) DESC) = 1\` to return all ties.`,
  },

  // ------------------------------------------------------------ Business days
  {
    id: 'common-business-days',
    company: 'Common (multiple companies)',
    title: 'Business days to resolve a ticket (skip weekends & holidays)',
    level: 'Hard',
    topics: ['Date functions', 'Recursive CTE', 'Calendar tables'],
    problem: `For each Jira ticket, compute the number of **business days** between \`create_date\` and \`resolved_date\`: count the days **after** the creation date up to and including the resolution date, skipping **Saturdays, Sundays** and dates in the \`holidays\` table.

Return \`ticket_id, create_date, resolved_date, business_days\`, ordered by \`ticket_id\`.

For reference: 2022-08-01 is a Monday; 2022-08-11 (Thu) and 2022-08-15 (Mon) are holidays.`,
    setup: `
CREATE TABLE jira_tickets (ticket_id TEXT, create_date DATE, resolved_date DATE);
INSERT INTO jira_tickets VALUES
 ('1','2022-08-01','2022-08-03'),
 ('2','2022-08-01','2022-08-12'),
 ('3','2022-08-01','2022-08-16');

CREATE TABLE holidays (holiday_date DATE, reason TEXT);
INSERT INTO holidays VALUES ('2022-08-11','Rakhi'), ('2022-08-15','Independence day');`,
    hints: [
      'Generate every calendar date in each ticket\'s range with a recursive CTE (`DATE(d, \'+1 day\')`).',
      '`STRFTIME(\'%w\', d)` returns 0 for Sunday and 6 for Saturday. Exclude those and anything in `holidays`.',
    ],
    solution: `
WITH RECURSIVE days(ticket_id, d, resolved_date) AS (
  SELECT ticket_id, DATE(create_date, '+1 day'), resolved_date
  FROM jira_tickets
  WHERE resolved_date > create_date
  UNION ALL
  SELECT ticket_id, DATE(d, '+1 day'), resolved_date
  FROM days
  WHERE d < resolved_date
)
SELECT t.ticket_id, t.create_date, t.resolved_date,
       COUNT(d.d) AS business_days
FROM jira_tickets t
LEFT JOIN days d
  ON d.ticket_id = t.ticket_id
 AND STRFTIME('%w', d.d) NOT IN ('0', '6')
 AND d.d NOT IN (SELECT holiday_date FROM holidays)
GROUP BY t.ticket_id, t.create_date, t.resolved_date
ORDER BY t.ticket_id;`,
    explanation: `The recursive CTE expands each ticket into one row per day after creation, up to the resolution date. The \`LEFT JOIN\` keeps only weekdays that aren't holidays, and \`COUNT(d.d)\` counts them (0 if none). This handles the "holiday falls on a weekend" case automatically, because a weekend date is already excluded once. In production you'd use a **calendar table** (one row per date, with \`is_business_day\`) instead of generating dates per query.`,
    notes: `The original used the SQL Server shortcut \`DATEDIFF(day) - 2 * DATEDIFF(week) - holidays\`. It's clever, but depends on SQL Server's week-boundary rules, miscounts when a range starts or ends on a weekend, and needed an "assignment" to handle weekend holidays. The date-expansion approach is portable and gives the same answers here: 2, 8 and 9.`,
  },

  // ------------------------------------------------------------ EXL
  {
    id: 'exl-max-min-city-per-state',
    company: 'EXL',
    title: 'Most and least populated city in every state',
    level: 'Easy',
    topics: ['Window functions', 'Conditional aggregation'],
    problem: `Given \`city_population(state, city, population)\`, return one row per state with its **most populated** and **least populated** city: \`state, highest_populated_city, lowest_populated_city\`, ordered by \`state\`.`,
    setup: `
CREATE TABLE city_population (state TEXT, city TEXT, population INT);
INSERT INTO city_population VALUES
 ('haryana','ambala',100), ('haryana','panipat',200), ('haryana','gurgaon',300),
 ('punjab','amritsar',150), ('punjab','ludhiana',400), ('punjab','jalandhar',250),
 ('maharashtra','mumbai',1000), ('maharashtra','pune',600), ('maharashtra','nagpur',300),
 ('karnataka','bangalore',900), ('karnataka','mysore',400), ('karnataka','mangalore',200);`,
    hints: [
      'Rank cities within each state twice: by population descending and ascending.',
      'Then pivot with `MAX(CASE WHEN rank_desc = 1 THEN city END)`.',
    ],
    solution: `
WITH ranked AS (
  SELECT *,
         ROW_NUMBER() OVER (PARTITION BY state ORDER BY population DESC) AS rn_desc,
         ROW_NUMBER() OVER (PARTITION BY state ORDER BY population ASC)  AS rn_asc
  FROM city_population
)
SELECT state,
       MAX(CASE WHEN rn_desc = 1 THEN city END) AS highest_populated_city,
       MAX(CASE WHEN rn_asc  = 1 THEN city END) AS lowest_populated_city
FROM ranked
GROUP BY state
ORDER BY state;`,
    explanation: `Two window rankings mark the top and bottom city in each state. Conditional aggregation then collapses each state to one row. Use \`RANK()\` instead if ties should be reported (you'd then need \`GROUP_CONCAT\` to list tied cities).`,
    alternatives: [
      {
        title: 'Compare to per-state MAX/MIN windows',
        sql: `
WITH w AS (
  SELECT *,
         MAX(population) OVER (PARTITION BY state) AS max_pop,
         MIN(population) OVER (PARTITION BY state) AS min_pop
  FROM city_population
)
SELECT state,
       MAX(CASE WHEN population = max_pop THEN city END) AS highest_populated_city,
       MAX(CASE WHEN population = min_pop THEN city END) AS lowest_populated_city
FROM w
GROUP BY state
ORDER BY state;`,
      },
    ],
    notes: `The original's first attempt doesn't run: it hard-codes rank 3 as "smallest" (which only works with exactly 3 cities per state), joins on \`city\` and then groups without aggregating. Its second and third attempts are correct. The third returned populations instead of city names.`,
  },

  // ------------------------------------------------------------ Honeywell
  {
    id: 'honeywell-best-movie-per-genre',
    company: 'Honeywell',
    title: 'Best movie per genre, shown as stars',
    level: 'Medium',
    topics: ['Joins', 'Window functions', 'String functions'],
    problem: `For a movie-streaming service, return each \`genre\` with its **best movie**: the one with the highest **average review rating**. Show the rating as a string of \`*\` characters: the average rounded to the nearest whole number (4.5 → \`*****\`, 4.0 → \`****\`).

If two movies tie on average rating (compare averages rounded to 2 decimals), pick the title that comes first alphabetically. Return \`genre, title, stars\`, ordered by \`genre\`.`,
    setup: `
CREATE TABLE movies (id INT PRIMARY KEY, genre TEXT, title TEXT);
INSERT INTO movies VALUES
 (1,'Action','The Dark Knight'), (2,'Action','Avengers: Infinity War'), (3,'Action','Gladiator'),
 (4,'Action','Die Hard'), (5,'Action','Mad Max: Fury Road'),
 (6,'Drama','The Shawshank Redemption'), (7,'Drama','Forrest Gump'), (8,'Drama','The Godfather'),
 (9,'Drama','Schindler''s List'), (10,'Drama','Fight Club'),
 (11,'Comedy','The Hangover'), (12,'Comedy','Superbad'), (13,'Comedy','Dumb and Dumber'),
 (14,'Comedy','Bridesmaids'), (15,'Comedy','Anchorman: The Legend of Ron Burgundy');

CREATE TABLE reviews (movie_id INT REFERENCES movies(id), rating DECIMAL(3,1));
INSERT INTO reviews VALUES
 (1,4.5),(1,4.0),(1,5.0), (2,4.2),(2,4.8),(2,3.9), (3,4.6),(3,3.8),(3,4.3),
 (4,4.1),(4,3.7),(4,4.4), (5,3.9),(5,4.5),(5,4.2), (6,4.8),(6,4.7),(6,4.9),
 (7,4.6),(7,4.9),(7,4.3), (8,4.9),(8,5.0),(8,4.8), (9,4.7),(9,4.9),(9,4.5),
 (10,4.6),(10,4.3),(10,4.7), (11,3.9),(11,4.0),(11,3.5), (12,3.7),(12,3.8),(12,4.2),
 (13,3.2),(13,3.5),(13,3.8), (14,3.8),(14,4.0),(14,4.2), (15,3.9),(15,4.0),(15,4.1);`,
    hints: [
      'Average per movie (join + `GROUP BY`), then `ROW_NUMBER() OVER (PARTITION BY genre ORDER BY avg DESC, title)`.',
      'SQLite has no `REPLICATE`: `SUBSTR(\'*****\', 1, n)` gives n stars.',
    ],
    solution: `
WITH avg_rating AS (
  SELECT m.genre, m.title, ROUND(AVG(r.rating), 2) AS avg_rating
  FROM movies m
  JOIN reviews r ON r.movie_id = m.id
  GROUP BY m.id, m.genre, m.title
),
ranked AS (
  SELECT *,
         ROW_NUMBER() OVER (PARTITION BY genre ORDER BY avg_rating DESC, title) AS rn
  FROM avg_rating
)
SELECT genre, title,
       SUBSTR('*****', 1, CAST(ROUND(avg_rating) AS INT)) AS stars
FROM ranked
WHERE rn = 1
ORDER BY genre;`,
    explanation: `Averages are rounded to 2 decimals **before** ranking, because floating-point averages of the "same" value can differ in the last bit (3.8, 4.0, 4.2 vs 3.9, 4.0, 4.1). Comedy has exactly that tie (4.0), broken by title. \`SUBSTR('*****', 1, n)\` builds the star string.`,
    notes: `The original used \`CEILING\` (which would turn 4.1 into 5 stars, not "nearest") and SQL Server's \`REPLICATE\`. PostgreSQL has \`REPEAT('*', n)\`; MySQL has \`REPEAT\` too.`,
  },

  // ------------------------------------------------------------ MakeMyTrip (4 parts)
  {
    id: 'makemytrip-segment-april-flights',
    company: 'MakeMyTrip',
    title: 'Users per segment and April-2022 flight bookers',
    level: 'Medium',
    topics: ['LEFT JOIN', 'Conditional aggregation', 'COUNT DISTINCT'],
    problem: `${MAKEMYTRIP_CONTEXT}

For each \`segment\`, return the **total number of users** and the **number of users who booked a flight in April 2022**. Return \`segment, total_users, apr_2022_flight_users\`, ordered by \`segment\`.`,
    setup: MAKEMYTRIP_SETUP,
    hints: [
      'Start from `user_table` and `LEFT JOIN` bookings so users without bookings still count.',
      '`COUNT(DISTINCT CASE WHEN <flight in April> THEN b.user_id END)` counts each qualifying user once.',
    ],
    solution: `
SELECT u.segment,
       COUNT(DISTINCT u.user_id) AS total_users,
       COUNT(DISTINCT CASE
               WHEN b.line_of_business = 'Flight'
                AND b.booking_date >= '2022-04-01' AND b.booking_date < '2022-05-01'
               THEN b.user_id END) AS apr_2022_flight_users
FROM user_table u
LEFT JOIN booking_table b ON b.user_id = u.user_id
GROUP BY u.segment
ORDER BY u.segment;`,
    explanation: `The join multiplies users by their bookings, so both counts use \`DISTINCT\`. The April filter lives inside the \`CASE\` rather than the \`WHERE\`: a \`WHERE\` would drop users with no April flights and break \`total_users\`. The half-open range \`>= '2022-04-01' AND < '2022-05-01'\` is safe even if dates carry a time.`,
    notes: `The original used a \`RIGHT JOIN\` and \`BETWEEN '2022-04-01' AND '2022-04-30'\`. That works for pure dates, but misses times later on 30 April if the column is a datetime.`,
  },
  {
    id: 'makemytrip-first-booking-hotel',
    company: 'MakeMyTrip',
    title: 'Users whose first booking was a hotel',
    level: 'Easy',
    topics: ['Window functions', 'ROW_NUMBER'],
    problem: `${MAKEMYTRIP_CONTEXT}

Find the users whose **first ever booking** was a **Hotel** booking. Return \`user_id\`, ordered by \`user_id\`.`,
    setup: MAKEMYTRIP_SETUP,
    hints: ['Number each user\'s bookings by date with `ROW_NUMBER()` and keep row 1.'],
    solution: `
WITH ordered AS (
  SELECT user_id, line_of_business,
         ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY booking_date, booking_id) AS rn
  FROM booking_table
)
SELECT user_id
FROM ordered
WHERE rn = 1 AND line_of_business = 'Hotel'
ORDER BY user_id;`,
    explanation: `\`booking_id\` is a tiebreaker in case a user made two bookings on the same day. Without it, "first" is ambiguous and the result could change between runs.`,
    alternatives: [
      {
        title: 'FIRST_VALUE window',
        sql: `
SELECT DISTINCT user_id
FROM (
  SELECT user_id,
         FIRST_VALUE(line_of_business) OVER (
           PARTITION BY user_id ORDER BY booking_date, booking_id) AS first_lob
  FROM booking_table
)
WHERE first_lob = 'Hotel'
ORDER BY user_id;`,
      },
    ],
  },
  {
    id: 'makemytrip-days-first-last-booking',
    company: 'MakeMyTrip',
    title: 'Days between each user\'s first and last booking',
    level: 'Easy',
    topics: ['Aggregation', 'Date functions'],
    problem: `${MAKEMYTRIP_CONTEXT}

For every user who has booked, return \`user_id, first_booking, last_booking, days_between\`, ordered by \`user_id\`.`,
    setup: MAKEMYTRIP_SETUP,
    hints: ['`MIN`/`MAX` per user, then a date difference. In SQLite: `JULIANDAY(a) - JULIANDAY(b)`.'],
    solution: `
SELECT user_id,
       MIN(booking_date) AS first_booking,
       MAX(booking_date) AS last_booking,
       CAST(JULIANDAY(MAX(booking_date)) - JULIANDAY(MIN(booking_date)) AS INT) AS days_between
FROM booking_table
GROUP BY user_id
ORDER BY user_id;`,
    explanation: `A single \`GROUP BY\` is enough; no CTE needed. \`JULIANDAY\` converts dates to day numbers so subtraction gives days. A user with one booking gets 0.`,
    notes: `SQL Server: \`DATEDIFF(day, MIN(..), MAX(..))\`. PostgreSQL: \`MAX(d) - MIN(d)\` on dates. MySQL: \`DATEDIFF(MAX(d), MIN(d))\`.`,
  },
  {
    id: 'makemytrip-bookings-by-segment-2022',
    company: 'MakeMyTrip',
    title: 'Flight and hotel bookings per segment in 2022',
    level: 'Easy',
    topics: ['Joins', 'GROUP BY'],
    problem: `${MAKEMYTRIP_CONTEXT}

Count the number of **Flight** and **Hotel** bookings in each segment for the year **2022**. Return \`segment, line_of_business, booking_count\`, ordered by \`segment, line_of_business\`.`,
    setup: MAKEMYTRIP_SETUP,
    hints: ['Join bookings to users for the segment, filter on a 2022 date range, then group by both columns.'],
    solution: `
SELECT u.segment, b.line_of_business, COUNT(*) AS booking_count
FROM booking_table b
JOIN user_table u ON u.user_id = b.user_id
WHERE b.booking_date >= '2022-01-01' AND b.booking_date < '2023-01-01'
GROUP BY u.segment, b.line_of_business
ORDER BY u.segment, b.line_of_business;`,
    explanation: `Filtering with a date **range** instead of \`YEAR(booking_date) = 2022\` keeps the predicate sargable, so an index on \`booking_date\` can be used. Interviewers like hearing that.`,
  },

  // ------------------------------------------------------------ Myntra
  {
    id: 'myntra-shopping-budget',
    company: 'Myntra',
    title: 'Shop within an 8,800 budget, category by category',
    level: 'Hard',
    topics: ['Recursive CTE', 'Running totals', 'Greedy logic'],
    problem: `A customer has a budget of **8,800** and shops category by category in this order: **Home & living**, then **Kids**, then **Gifts**. Within a category they consider products **cheapest first**. They buy a product if it still fits in the remaining budget, and **skip** it if not (then carry on with the next product).

Return the products bought: \`product_id, category, price, total_spent\` (running total after each purchase), in purchase order.`,
    setup: `
CREATE TABLE myntra_products (product_id INT, category TEXT, price INT);
INSERT INTO myntra_products VALUES
 (1,'Home & living',2000), (2,'Home & living',3500), (3,'Home & living',15000),
 (4,'Kids',1200), (5,'Kids',1500), (6,'Kids',6000),
 (7,'Gifts',500), (8,'Gifts',600), (9,'Gifts',4500);`,
    hints: [
      'Put all products in one shopping order: category priority, then price.',
      'Because "skip and continue" depends on what was bought before, a plain running `SUM() OVER` isn\'t enough. Walk the list with a recursive CTE that carries the amount spent so far.',
    ],
    solution: `
WITH RECURSIVE ordered AS (
  SELECT *,
         ROW_NUMBER() OVER (
           ORDER BY CASE category WHEN 'Home & living' THEN 1 WHEN 'Kids' THEN 2 ELSE 3 END,
                    price, product_id) AS step
  FROM myntra_products
),
walk(step, product_id, category, price, spent, bought) AS (
  SELECT 0, NULL, NULL, NULL, 0, 0
  UNION ALL
  SELECT o.step, o.product_id, o.category, o.price,
         CASE WHEN w.spent + o.price <= 8800 THEN w.spent + o.price ELSE w.spent END,
         CASE WHEN w.spent + o.price <= 8800 THEN 1 ELSE 0 END
  FROM walk w
  JOIN ordered o ON o.step = w.step + 1
)
SELECT product_id, category, price, spent AS total_spent
FROM walk
WHERE bought = 1
ORDER BY step;`,
    explanation: `The recursive CTE visits products one at a time in shopping order, carrying \`spent\`. Each step either buys the product (it fits) or skips it. Home & living: 2,000 + 3,500 (15,000 skipped). Kids: 1,200 + 1,500 (6,000 skipped). Gifts: 500 brings the total to 8,700, and the rest don't fit.`,
    notes: `The original question was unclear, and its solution only handled two categories using per-category running totals. It also filtered \`category = 'Home & Living'\`, which never matches \`'Home & living'\` in the data under a case-sensitive comparison. Here the rules are stated explicitly and the greedy walk works for any number of categories. Follow-up: "maximize the number of products" is a different (knapsack-style) problem. Sorting all products by price gives the greedy answer for the count.`,
  },

  // ------------------------------------------------------------ Olympics
  {
    id: 'common-gold-only-swimmers',
    company: 'Common (multiple companies)',
    title: 'Swimmers who won only gold medals',
    level: 'Easy',
    topics: ['Subqueries', 'UNION ALL', 'HAVING'],
    problem: `Each row in \`events\` is a race with its \`gold\`, \`silver\` and \`bronze\` winners. Find swimmers who have won **only gold** medals (never silver or bronze), and how many golds each won. Return \`player_name, no_of_gold_medals\`, ordered by \`player_name\`.`,
    setup: `
CREATE TABLE events (id INT, event TEXT, year INT, gold TEXT, silver TEXT, bronze TEXT);
INSERT INTO events VALUES
 (1,'100m',2016,'Amthhew Mcgarray','donald','barbara'),
 (2,'200m',2016,'Nichole','Alvaro Eaton','janet Smith'),
 (3,'500m',2016,'Charles','Nichole','Susana'),
 (4,'100m',2016,'Ronald','maria','paula'),
 (5,'200m',2016,'Alfred','carol','Steven'),
 (6,'500m',2016,'Nichole','Alfred','Brandon'),
 (7,'100m',2016,'Charles','Dennis','Susana'),
 (8,'200m',2016,'Thomas','Dawn','catherine'),
 (9,'500m',2016,'Thomas','Dennis','paula'),
 (10,'100m',2016,'Charles','Dennis','Susana'),
 (11,'200m',2016,'jessica','Donald','Stefeney'),
 (12,'500m',2016,'Thomas','Steven','Catherine');`,
    hints: [
      'Count golds per person, excluding anyone who appears in the silver or bronze columns.',
      'Or unpivot all three columns into (player, medal) rows with `UNION ALL` and use `HAVING`.',
    ],
    solution: `
SELECT gold AS player_name, COUNT(*) AS no_of_gold_medals
FROM events
WHERE gold NOT IN (SELECT silver FROM events WHERE silver IS NOT NULL
                   UNION ALL
                   SELECT bronze FROM events WHERE bronze IS NOT NULL)
GROUP BY gold
ORDER BY player_name;`,
    explanation: `The subquery lists everyone who ever won silver or bronze. The \`IS NOT NULL\` filters matter: with \`NOT IN\`, a single NULL in the subquery makes every comparison UNKNOWN and returns **no rows**. Nichole and Alfred are excluded (they also won silver).`,
    alternatives: [
      {
        title: 'Unpivot with UNION ALL, then HAVING',
        sql: `
WITH medals AS (
  SELECT gold AS player_name, 'gold' AS medal FROM events
  UNION ALL SELECT silver, 'silver' FROM events
  UNION ALL SELECT bronze, 'bronze' FROM events
)
SELECT player_name, COUNT(*) AS no_of_gold_medals
FROM medals
GROUP BY player_name
HAVING COUNT(DISTINCT medal) = 1 AND MAX(medal) = 'gold'
ORDER BY player_name;`,
      },
    ],
  },

  // ------------------------------------------------------------ PwC
  {
    id: 'pwc-source-target-diff',
    company: 'PwC',
    title: 'Compare source and target tables (new, missing, mismatched)',
    level: 'Medium',
    topics: ['FULL OUTER JOIN', 'COALESCE', 'NULL handling'],
    problem: `A data pipeline copies \`source\` into \`target\`. Reconcile them by \`id\`. Return every \`id\` that differs, with a \`comment\`:
- \`'New in source'\`: the id exists only in source.
- \`'New in target'\`: the id exists only in target.
- \`'Mismatch'\`: the id exists in both but \`name\` differs.

Return \`id, comment\`, ordered by \`id\`.`,
    setup: `
CREATE TABLE source (id INT, name TEXT);
INSERT INTO source VALUES (1,'A'),(2,'B'),(3,'C'),(4,'D');

CREATE TABLE target (id INT, name TEXT);
INSERT INTO target VALUES (1,'A'),(2,'B'),(4,'X'),(5,'F');`,
    hints: [
      'A `FULL OUTER JOIN` on `id` keeps rows from both sides.',
      'Which side is NULL tells you which comment to use. `COALESCE(s.id, t.id)` gives the id either way.',
    ],
    solution: `
SELECT COALESCE(s.id, t.id) AS id,
       CASE
         WHEN t.id IS NULL THEN 'New in source'
         WHEN s.id IS NULL THEN 'New in target'
         ELSE 'Mismatch'
       END AS comment
FROM source s
FULL OUTER JOIN target t ON s.id = t.id
WHERE s.id IS NULL OR t.id IS NULL OR s.name IS NOT t.name
ORDER BY id;`,
    explanation: `\`FULL OUTER JOIN\` keeps unmatched rows from both tables, with NULLs on the missing side. Testing the **id** for NULL (not the name) is more robust: a NULL \`name\` in a real row won't be mistaken for "missing". \`IS NOT\` is SQLite's null-safe "different from" (\`IS DISTINCT FROM\` in PostgreSQL).`,
    notes: `\`FULL OUTER JOIN\` needs SQLite 3.39+ (the playground has 3.49). On older SQLite or MySQL, emulate it with \`LEFT JOIN ... UNION ... RIGHT JOIN\` (or a \`LEFT JOIN\` in each direction). The original compared \`s.name != t.name\`, which silently ignores rows where either name is NULL.`,
  },

  // ------------------------------------------------------------ Spotify (5 parts)
  {
    id: 'spotify-daily-active-users',
    company: 'Spotify',
    title: 'Daily active users',
    level: 'Easy',
    topics: ['GROUP BY', 'COUNT DISTINCT'],
    problem: `${SPOTIFY_CONTEXT}

A user is **active** on a date if they have any event that day. Return \`event_date, active_users\`, ordered by date.`,
    setup: SPOTIFY_SETUP,
    hints: ['`COUNT(DISTINCT user_id)` per `event_date`, because one user can have two events in a day.'],
    solution: `
SELECT event_date, COUNT(DISTINCT user_id) AS active_users
FROM activity
GROUP BY event_date
ORDER BY event_date;`,
    explanation: `\`DISTINCT\` matters on 2022-01-03 and 2022-01-04, where users installed and purchased on the same day. Without it they'd be counted twice.`,
  },
  {
    id: 'spotify-weekly-active-users',
    company: 'Spotify',
    title: 'Weekly active users',
    level: 'Easy',
    topics: ['Date functions', 'COUNT DISTINCT'],
    problem: `${SPOTIFY_CONTEXT}

Return the number of distinct active users **per week**. Use weeks that start on **Monday** (\`STRFTIME('%W', date)\` in SQLite: 2022-01-01 and 2022-01-02 fall in week 00, and Monday 2022-01-03 starts week 01). Return \`week, active_users\`, ordered by \`week\`.`,
    setup: SPOTIFY_SETUP,
    hints: ['Group by a week key derived from the date, and count distinct users.'],
    solution: `
SELECT STRFTIME('%W', event_date) AS week,
       COUNT(DISTINCT user_id) AS active_users
FROM activity
GROUP BY week
ORDER BY week;`,
    explanation: `Always ask which week definition the interviewer wants. SQL Server's \`DATEPART(week)\` starts weeks on Sunday and counts 1 January as week 1; ISO weeks start on Monday and can assign early January to the previous year's week 52. In real reports, also include the year (\`STRFTIME('%Y-%W', d)\`).`,
    notes: `The original used \`DATEPART(week, event_date)\`, which would put 2022-01-02 (a Sunday) in week 2. The week boundary is a definition question, not a SQL question, so state your assumption out loud.`,
  },
  {
    id: 'spotify-same-day-purchase',
    company: 'Spotify',
    title: 'Users who purchased on the same day they installed',
    level: 'Medium',
    topics: ['GROUP BY / HAVING', 'LEFT JOIN', 'Conditional aggregation'],
    problem: `${SPOTIFY_CONTEXT}

For **every date** in the data, count the users who **installed and purchased on that same day**. Dates with no such users should show 0. Return \`event_date, same_day_buyers\`, ordered by date.`,
    setup: SPOTIFY_SETUP,
    hints: [
      'Per (user, date), a same-day buyer has 2 distinct event names.',
      'To show 0 for other dates, aggregate per date and count conditionally, instead of filtering rows away.',
    ],
    solution: `
WITH per_user_day AS (
  SELECT event_date, user_id, COUNT(DISTINCT event_name) AS events
  FROM activity
  GROUP BY event_date, user_id
)
SELECT event_date, SUM(events = 2) AS same_day_buyers
FROM per_user_day
GROUP BY event_date
ORDER BY event_date;`,
    explanation: `The inner query collapses each user's day. The outer one counts users with both events, using SQLite's boolean-as-integer (\`SUM(events = 2)\`). In other engines, use \`SUM(CASE WHEN events = 2 THEN 1 ELSE 0 END)\` or \`COUNT(*) FILTER (WHERE ...)\`. Days like 2022-01-01 keep a 0 instead of disappearing.`,
  },
  {
    id: 'spotify-paid-users-by-country',
    company: 'Spotify',
    title: 'Share of paying users: India, USA, others',
    level: 'Medium',
    topics: ['CASE', 'Window functions', 'Percentages'],
    problem: `${SPOTIFY_CONTEXT}

Of all users who **purchased**, what percentage are from **India**, from the **USA**, and from **all other countries** combined? Return \`country_group, paid_users, pct_paid_users\` (rounded to 2 decimals), ordered by \`country_group\`.`,
    setup: SPOTIFY_SETUP,
    hints: [
      'Bucket countries with `CASE WHEN country IN (\'India\',\'USA\') THEN country ELSE \'Others\' END`.',
      'Divide each bucket by the total using `SUM(...) OVER ()`, and multiply by `100.0` to avoid integer division.',
    ],
    solution: `
WITH buyers AS (
  SELECT CASE WHEN country IN ('India', 'USA') THEN country ELSE 'Others' END AS country_group,
         COUNT(DISTINCT user_id) AS paid_users
  FROM activity
  WHERE event_name = 'app-purchase'
  GROUP BY country_group
)
SELECT country_group, paid_users,
       ROUND(100.0 * paid_users / SUM(paid_users) OVER (), 2) AS pct_paid_users
FROM buyers
ORDER BY country_group;`,
    explanation: `\`SUM(paid_users) OVER ()\` is the grand total on every row, so no separate total CTE or cross join is needed. \`100.0\` forces decimal division: \`100 * 2 / 5\` in integer math would truncate.`,
    notes: `The original computed the total in a second CTE and cross-joined it, which also works. The window-function version is shorter and a good thing to show.`,
  },
  {
    id: 'spotify-next-day-purchase',
    company: 'Spotify',
    title: 'Users who purchased the day after installing',
    level: 'Medium',
    topics: ['LAG', 'Date functions', 'LEFT JOIN'],
    problem: `${SPOTIFY_CONTEXT}

For **every date** in the data, count users who **purchased on that date** having **installed exactly one day earlier**. Dates with none should show 0. Return \`event_date, next_day_buyers\`, ordered by date.`,
    setup: SPOTIFY_SETUP,
    hints: [
      '`LAG(event_name)` and `LAG(event_date)` over each user\'s events give the previous event.',
      'Compare dates with `DATE(prev_date, \'+1 day\') = event_date`, then aggregate per date over all dates.',
    ],
    solution: `
WITH with_prev AS (
  SELECT *,
         LAG(event_name) OVER (PARTITION BY user_id ORDER BY event_date, event_name) AS prev_event,
         LAG(event_date) OVER (PARTITION BY user_id ORDER BY event_date, event_name) AS prev_date
  FROM activity
)
SELECT event_date,
       SUM(event_name = 'app-purchase'
           AND prev_event = 'app-installed'
           AND DATE(prev_date, '+1 day') = event_date) AS next_day_buyers
FROM with_prev
GROUP BY event_date
ORDER BY event_date;`,
    explanation: `\`LAG\` looks at each user's previous event. \`event_name\` is a tiebreaker for same-day install and purchase: 'app-installed' sorts before 'app-purchase'. Summing a boolean per date keeps zero-count dates. Only user 1 qualifies (installed 01-01, bought 01-02); user 3 waited two days.`,
    notes: `SQL Server: \`DATEDIFF(day, prev_date, event_date) = 1\`. PostgreSQL: \`event_date - prev_date = 1\`. The original didn't break same-day ties, so the order of install vs purchase on one day was undefined.`,
  },

  // ------------------------------------------------------------ Swiggy
  {
    id: 'swiggy-low-stock-streaks',
    company: 'Swiggy',
    title: 'Stock below 50 for two or more consecutive days',
    level: 'Hard',
    topics: ['Gaps and islands', 'Window functions', 'Date functions'],
    problem: `\`stock\` records a supplier's quantity of a product on some dates (not every day has a row). Find every streak where \`stock_quantity < 50\` on **two or more consecutive calendar days** for the same supplier and product.

Return \`supplier_id, product_id, days, streak_start\`, ordered by \`supplier_id, product_id, streak_start\`.`,
    setup: `
CREATE TABLE stock (supplier_id INT, product_id INT, stock_quantity INT, record_date DATE);
INSERT INTO stock VALUES
 (1,1,60,'2022-01-01'),(1,1,40,'2022-01-02'),(1,1,35,'2022-01-03'),(1,1,45,'2022-01-04'),
 (1,1,51,'2022-01-06'),(1,1,55,'2022-01-09'),(1,1,25,'2022-01-10'),(1,1,48,'2022-01-11'),
 (1,1,45,'2022-01-15'),(1,1,38,'2022-01-16'),
 (1,2,45,'2022-01-08'),(1,2,40,'2022-01-09'),
 (2,1,45,'2022-01-06'),(2,1,55,'2022-01-07'),
 (2,2,45,'2022-01-08'),(2,2,48,'2022-01-09'),(2,2,35,'2022-01-10'),(2,2,52,'2022-01-15'),
 (2,2,23,'2022-01-16');`,
    hints: [
      'This is **gaps and islands**: keep only the low-stock rows, then find runs of consecutive dates.',
      'For consecutive dates, `date - ROW_NUMBER()` is constant across a run. In SQLite: `JULIANDAY(record_date) - ROW_NUMBER() OVER (...)`.',
    ],
    solution: `
WITH low AS (
  SELECT supplier_id, product_id, record_date,
         JULIANDAY(record_date)
           - ROW_NUMBER() OVER (PARTITION BY supplier_id, product_id ORDER BY record_date) AS grp
  FROM stock
  WHERE stock_quantity < 50
)
SELECT supplier_id, product_id, COUNT(*) AS days, MIN(record_date) AS streak_start
FROM low
GROUP BY supplier_id, product_id, grp
HAVING COUNT(*) >= 2
ORDER BY supplier_id, product_id, streak_start;`,
    explanation: `Within a run of consecutive days, the date goes up by 1 and the row number goes up by 1, so their difference is constant. That difference identifies the island. Grouping by it gives each streak's length and start. A gap (e.g. 01-04 → 01-10) changes the difference and starts a new island.`,
    alternatives: [
      {
        title: 'LAG + running sum to number the islands',
        sql: `
WITH low AS (
  SELECT supplier_id, product_id, record_date,
         LAG(record_date) OVER (PARTITION BY supplier_id, product_id ORDER BY record_date) AS prev
  FROM stock WHERE stock_quantity < 50
),
flagged AS (
  SELECT *,
         SUM(CASE WHEN prev IS NOT NULL AND JULIANDAY(record_date) - JULIANDAY(prev) = 1
                  THEN 0 ELSE 1 END)
           OVER (PARTITION BY supplier_id, product_id ORDER BY record_date) AS grp
  FROM low
)
SELECT supplier_id, product_id, COUNT(*) AS days, MIN(record_date) AS streak_start
FROM flagged
GROUP BY supplier_id, product_id, grp
HAVING COUNT(*) >= 2
ORDER BY supplier_id, product_id, streak_start;`,
      },
    ],
    notes: `The original used the LAG + running-sum approach with \`DATEDIFF\`. Both are standard. The \`date - ROW_NUMBER()\` trick is shorter and worth memorizing, because it solves "consecutive logins", "winning streaks" and "consecutive seats" too.`,
  },

  // ------------------------------------------------------------ Tiger Analytics (2)
  {
    id: 'tiger-origin-final-destination',
    company: 'Tiger Analytics',
    title: 'Origin and final destination of each customer\'s journey',
    level: 'Medium',
    topics: ['Self join', 'Anti-join'],
    problem: `Each customer (\`cid\`) took a multi-leg journey; each row in \`flights\` is one leg. Legs chain together: one leg's \`destination\` is the next leg's \`origin\`.

For each customer, return the journey's starting \`origin\` and its \`final_destination\`, ordered by \`cid\`. Your query should work for **any number of legs**.`,
    setup: `
CREATE TABLE flights (cid TEXT, fid TEXT, origin TEXT, destination TEXT);
INSERT INTO flights VALUES
 ('1','f1','Del','Hyd'), ('1','f2','Hyd','Blr'),
 ('2','f3','Mum','Agra'), ('2','f4','Agra','Kol');`,
    hints: [
      'The starting origin is an origin that is **not** the destination of any of that customer\'s legs.',
      'The final destination is a destination that is **not** the origin of any of their legs.',
    ],
    solution: `
SELECT s.cid, s.origin, e.destination AS final_destination
FROM flights s
JOIN flights e ON e.cid = s.cid
WHERE NOT EXISTS (SELECT 1 FROM flights x WHERE x.cid = s.cid AND x.destination = s.origin)
  AND NOT EXISTS (SELECT 1 FROM flights x WHERE x.cid = e.cid AND x.origin = e.destination)
ORDER BY s.cid;`,
    explanation: `The first leg is the one whose origin nobody flew into. The last leg is the one whose destination nobody flew out of. Both checks are scoped to the same \`cid\`. This works for 2, 3 or 10 legs, unlike a single self-join that only connects two legs.`,
    notes: `The original self-joined on \`o.destination = d.origin\` **without matching \`cid\`**. With more customers, that connects one customer's leg to another's when cities coincide, and it only handles exactly two legs. A recursive CTE that walks the chain is another general solution.`,
  },
  {
    id: 'tiger-new-customers-per-month',
    company: 'Tiger Analytics',
    title: 'New customers acquired each month',
    level: 'Easy',
    topics: ['Aggregation', 'Window functions'],
    problem: `Given \`sales(order_date, customer, qty)\`, count how many **new** customers were acquired each month (a customer is new in the month of their **first** order). Return \`month, new_customers\` (month as \`YYYY-MM\`), ordered by month.`,
    setup: `
CREATE TABLE sales (order_date DATE, customer TEXT, qty INT);
INSERT INTO sales VALUES
 ('2021-01-01','C1',20), ('2021-01-01','C2',30),
 ('2021-02-01','C1',10), ('2021-02-01','C3',15),
 ('2021-03-01','C5',19), ('2021-03-01','C4',10),
 ('2021-04-01','C3',13), ('2021-04-01','C5',15), ('2021-04-01','C6',10);`,
    hints: ['Find each customer\'s first order date with `MIN`, then count customers per first month.'],
    solution: `
SELECT STRFTIME('%Y-%m', first_order) AS month, COUNT(*) AS new_customers
FROM (SELECT customer, MIN(order_date) AS first_order FROM sales GROUP BY customer)
GROUP BY month
ORDER BY month;`,
    explanation: `\`MIN(order_date)\` per customer is simpler than numbering rows. Grouping by month (not the exact date) matters once orders fall on different days of the month. Follow-up: to list months with 0 new customers, left join from a month calendar.`,
    alternatives: [
      {
        title: 'ROW_NUMBER to find first orders',
        sql: `
WITH firsts AS (
  SELECT customer, order_date,
         ROW_NUMBER() OVER (PARTITION BY customer ORDER BY order_date) AS rn
  FROM sales
)
SELECT STRFTIME('%Y-%m', order_date) AS month, COUNT(*) AS new_customers
FROM firsts WHERE rn = 1
GROUP BY month ORDER BY month;`,
      },
    ],
  },

  // ------------------------------------------------------------ Tredence
  {
    id: 'tredence-consecutive-free-seats',
    company: 'Tredence',
    title: 'Consecutive available cinema seats',
    level: 'Medium',
    topics: ['LAG / LEAD', 'Gaps and islands'],
    problem: `Friends want to sit together. In \`cinema(seat_id, free)\`, \`free = 1\` means the seat is available, and seat ids are consecutive along the row. Return every \`seat_id\` that is free **and** has a free neighbour on at least one side, ordered by \`seat_id\`.`,
    setup: `
CREATE TABLE cinema (seat_id INT PRIMARY KEY, free INT);
INSERT INTO cinema VALUES
 (1,1),(2,0),(3,1),(4,1),(5,1),(6,0),(7,1),(8,1),(9,0),(10,1),
 (11,0),(12,1),(13,0),(14,1),(15,1),(16,0),(17,1),(18,1),(19,1),(20,1);`,
    hints: ['`LAG(free)` and `LEAD(free)` ordered by `seat_id` show the neighbours\' status.'],
    solution: `
SELECT seat_id
FROM (
  SELECT seat_id, free,
         LAG(free)  OVER (ORDER BY seat_id) AS prev_free,
         LEAD(free) OVER (ORDER BY seat_id) AS next_free
  FROM cinema
)
WHERE free = 1 AND (prev_free = 1 OR next_free = 1)
ORDER BY seat_id;`,
    explanation: `A free seat qualifies when either neighbour is free. At the edges, \`LAG\`/\`LEAD\` return NULL, which simply fails the comparison. Seats 1, 10 and 12 are free but isolated.`,
    alternatives: [
      {
        title: 'Gaps and islands: keep islands of size ≥ 2',
        sql: `
WITH f AS (
  SELECT seat_id, seat_id - ROW_NUMBER() OVER (ORDER BY seat_id) AS grp
  FROM cinema WHERE free = 1
)
SELECT seat_id FROM (
  SELECT seat_id, COUNT(*) OVER (PARTITION BY grp) AS run_len FROM f
)
WHERE run_len >= 2
ORDER BY seat_id;`,
      },
      {
        title: 'Self join on adjacent seats',
        sql: `
SELECT DISTINCT c1.seat_id
FROM cinema c1
JOIN cinema c2 ON ABS(c1.seat_id - c2.seat_id) = 1
WHERE c1.free = 1 AND c2.free = 1
ORDER BY c1.seat_id;`,
      },
    ],
    notes: `Follow-up: "Find blocks of at least **N** seats." Only the gaps-and-islands version generalizes; change \`>= 2\` to \`>= N\`.`,
  },

  // ------------------------------------------------------------ Zepto
  {
    id: 'zepto-repeat-numbers',
    company: 'Zepto',
    title: 'Repeat each number n times, without a recursive CTE',
    level: 'Medium',
    topics: ['Cross join', 'Numbers table'],
    problem: `Table \`numbers(n)\` holds positive integers. Output each number **n times**: 1 → \`1\`; 2 → \`2, 2\`; 3 → \`3, 3, 3\`; and so on. Return a single column \`n\`, ordered by \`n\`.

**Constraint:** don't use a recursive CTE. (The data includes 9, so the numbers aren't a gap-free sequence.)`,
    setup: `
CREATE TABLE numbers (n INT);
INSERT INTO numbers VALUES (1),(2),(3),(4),(5),(9);`,
    hints: [
      'Join each `n` to a list of counters 1..n: `JOIN counters c ON c.k <= n`.',
      'Self-joining `numbers` to itself only works if it contains every value 1..max. With 9 present, build a separate counter list (digits cross-joined with digits gives 0–99).',
    ],
    solution: `
WITH digits(d) AS (
  VALUES (0),(1),(2),(3),(4),(5),(6),(7),(8),(9)
),
counters AS (
  SELECT t.d * 10 + u.d + 1 AS k FROM digits t CROSS JOIN digits u   -- 1..100
)
SELECT nb.n
FROM numbers nb
JOIN counters c ON c.k <= nb.n
ORDER BY nb.n;`,
    explanation: `Cross-joining two 10-row digit lists makes a 100-row counter table without recursion. Joining on \`k <= n\` produces exactly n rows per number (9 → nine rows). This "numbers table" trick is the standard way to generate rows in SQL.`,
    alternatives: [
      {
        title: 'With a recursive CTE (the approach the interviewer ruled out)',
        sql: `
WITH RECURSIVE rep(n, k) AS (
  SELECT n, 1 FROM numbers
  UNION ALL
  SELECT n, k + 1 FROM rep WHERE k < n
)
SELECT n FROM rep ORDER BY n;`,
      },
    ],
    notes: `The original's "approach 1" self-joined \`numbers\` (\`n1.n >= n2.n\`), which outputs only 6 rows for 9 (since 6, 7 and 8 are missing). Its "approach 2" used SQL Server's \`sys.all_columns\` as a row source. PostgreSQL has \`generate_series(1, n)\`, which makes this trivial.`,
  },
];
