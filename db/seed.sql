INSERT INTO users (id, first_name, last_name) VALUES
  (7, 'Mina', 'Cho'),
  (3, 'Ada', 'Okonkwo'),
  (18, 'Luis', 'Ortega'),
  (24, 'Priya', 'Raman'),
  (12, 'John', 'Smith');

INSERT INTO addresses (user_id, street_address, city, state, postal_code) VALUES
  (7, '88 Pine Street', 'Seattle', 'WA', 98101),
  (3, '410 W Lake Street', 'Chicago', 'IL', 60601),
  (18, '1200 S Congress Ave', 'Austin', 'TX', 78704),
  (24, '55 N 1st Street', 'San Jose', 'CA', 95113),
  (12, '21 2nd Street', 'New York', 'NY', 10021);

INSERT INTO phone_numbers (user_id, number) VALUES
  (7, '206 555-0144'),
  (3, '312 555-0190'),
  (18, '512 555-0172'),
  (18, '512 555-0118'),
  (24, '408 555-0166'),
  (12, '212 555-1234'),
  (12, '646 555-4567');
