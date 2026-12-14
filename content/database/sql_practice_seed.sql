-- DevTrack practice schema (SQLite). Small on purpose, with deliberate edge cases:
-- a customer with no orders, a NULL email, duplicate emails differing by case,
-- an order with no items, a cancelled + a returned order, a product never sold,
-- salary ties, an employee with no department, the CEO with no manager,
-- duplicate logins on the same day, gaps in login streaks, and a partial payment.

CREATE TABLE departments (department_id INTEGER PRIMARY KEY, name TEXT NOT NULL);
INSERT INTO departments VALUES (1,'Engineering'),(2,'Sales'),(3,'Finance'),(4,'Legal');

CREATE TABLE employees (
  employee_id INTEGER PRIMARY KEY, name TEXT NOT NULL,
  department_id INTEGER REFERENCES departments(department_id),
  manager_id INTEGER REFERENCES employees(employee_id),
  salary INTEGER, hire_date DATE
);
INSERT INTO employees VALUES
 (1,'Asha',1,NULL,250000,'2015-03-01'),
 (2,'Bilal',1,1,180000,'2017-06-15'),
 (3,'Chen',1,2,150000,'2019-01-10'),
 (4,'Divya',1,2,150000,'2020-08-01'),
 (5,'Eitan',1,2,120000,'2023-02-20'),
 (6,'Fatima',2,1,160000,'2016-11-05'),
 (7,'Gopal',2,6,90000,'2021-04-12'),
 (8,'Hana',2,6,95000,'2022-09-30'),
 (9,'Ivan',3,1,140000,'2018-07-07'),
 (10,'Jaya',3,9,140000,'2024-01-15'),
 (11,'Karan',NULL,1,70000,'2025-05-01');

CREATE TABLE customers (
  customer_id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT,
  country TEXT, signup_date DATE
);
INSERT INTO customers VALUES
 (1,'Arjun','arjun@mail.com','India','2024-01-05'),
 (2,'Bella','bella@mail.com','USA','2024-01-20'),
 (3,'Carlos','carlos@mail.com','Spain','2024-02-11'),
 (4,'Deepa','DEEPA@mail.com','India','2024-03-02'),
 (5,'Deepa K','deepa@mail.com','India','2024-03-09'),
 (6,'Erik',NULL,'Sweden','2024-04-18'),
 (7,'Fiona','fiona@mail.com','USA','2024-05-25'),
 (8,'Gita','gita@mail.com','India','2024-06-30');   -- never ordered

CREATE TABLE products (
  product_id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT, price REAL
);
INSERT INTO products VALUES
 (1,'Laptop','Electronics',1200),(2,'Phone','Electronics',800),
 (3,'Headphones','Electronics',150),(4,'Desk','Furniture',300),
 (5,'Chair','Furniture',150),(6,'Notebook','Stationery',5),
 (7,'Pen','Stationery',2),(8,'Lamp','Furniture',45);  -- Lamp never sold

CREATE TABLE orders (
  order_id INTEGER PRIMARY KEY,
  customer_id INTEGER REFERENCES customers(customer_id),
  order_date DATE, status TEXT  -- 'placed','shipped','cancelled','returned'
);
INSERT INTO orders VALUES
 (101,1,'2024-01-10','shipped'),(102,1,'2024-02-14','shipped'),
 (103,2,'2024-02-15','cancelled'),(104,3,'2024-03-01','shipped'),
 (105,4,'2024-03-05','returned'),(106,1,'2024-03-20','shipped'),
 (107,5,'2024-04-02','placed'),(108,2,'2024-04-15','shipped'),
 (109,7,'2024-06-01','shipped'),(110,6,'2024-06-03','placed'),  -- 110 has no items
 (111,3,'2024-06-20','shipped'),(112,7,'2024-07-04','shipped');

CREATE TABLE order_items (
  order_id INTEGER REFERENCES orders(order_id),
  product_id INTEGER REFERENCES products(product_id),
  quantity INTEGER, unit_price REAL,
  PRIMARY KEY (order_id, product_id)
);
INSERT INTO order_items VALUES
 (101,1,1,1200),(101,3,2,150),(102,6,10,5),(102,7,20,2),
 (103,2,1,800),(104,4,1,300),(104,5,4,150),(105,2,1,780),
 (106,3,1,140),(106,6,5,5),(107,1,1,1150),(108,2,2,800),
 (109,5,2,150),(109,7,10,2),(111,1,1,1200),(111,2,1,800),(112,3,3,150);

CREATE TABLE payments (
  payment_id INTEGER PRIMARY KEY,
  order_id INTEGER REFERENCES orders(order_id),
  amount REAL, paid_at DATETIME, method TEXT
);
INSERT INTO payments VALUES
 (1,101,1500,'2024-01-10 10:05:00','card'),
 (2,102,90,'2024-02-14 18:30:00','upi'),
 (3,104,500,'2024-03-01 09:00:00','card'),     -- partial: order total is 900
 (4,104,400,'2024-03-03 12:00:00','card'),
 (5,105,780,'2024-03-05 11:11:00','wallet'),
 (6,106,165,'2024-03-20 20:00:00','upi'),
 (7,108,1600,'2024-04-15 08:45:00','card'),
 (8,109,320,'2024-06-01 13:00:00','upi'),
 (9,111,2000,'2024-06-20 16:20:00','card'),
 (10,112,450,'2024-07-04 07:00:00','card');

CREATE TABLE logins (user_id INTEGER, login_date DATE);  -- duplicates per day allowed
INSERT INTO logins VALUES
 (1,'2024-06-01'),(1,'2024-06-02'),(1,'2024-06-02'),(1,'2024-06-03'),(1,'2024-06-05'),
 (2,'2024-06-01'),(2,'2024-06-03'),(2,'2024-06-04'),(2,'2024-06-05'),(2,'2024-06-06'),
 (3,'2024-06-02'),(3,'2024-06-02'),
 (4,'2024-06-10'),(4,'2024-06-11'),(4,'2024-06-12');

CREATE TABLE events (
  event_id INTEGER PRIMARY KEY, user_id INTEGER, event_type TEXT, event_ts DATETIME
);
INSERT INTO events VALUES
 (1,1,'signup','2024-06-01 09:00:00'),(2,1,'view','2024-06-01 09:05:00'),
 (3,1,'add_to_cart','2024-06-01 09:12:00'),(4,1,'purchase','2024-06-01 09:20:00'),
 (5,2,'signup','2024-06-01 10:00:00'),(6,2,'view','2024-06-01 10:01:00'),
 (7,2,'view','2024-06-01 11:30:00'),(8,2,'add_to_cart','2024-06-01 11:35:00'),
 (9,3,'signup','2024-06-02 08:00:00'),(10,3,'view','2024-06-02 08:10:00'),
 (11,4,'signup','2024-06-10 12:00:00'),(12,4,'purchase','2024-06-10 12:03:00');
