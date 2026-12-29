create table products (id int primary key, stock int not null);
create table orders (id int generated always as identity primary key, product_id int not null, quantity int not null);
create table jobs (id int generated always as identity primary key, status text not null default 'waiting');
create table accounts (id int primary key, balance int not null);
create table customers (id int generated always as identity primary key, email text unique not null, name text not null default '');
create table points (customer_id int not null, amount int not null);
create table audit_log (id int generated always as identity primary key, message text not null);
