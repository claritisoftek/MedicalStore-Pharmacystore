// Additive, in foreign-key order for both migrations and portable backups.
const name =
  "id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(160) COLLATE utf8mb4_bin NOT NULL UNIQUE";
export const finderSchema = {
  branches: name,
  warehouses:
    "id INT AUTO_INCREMENT PRIMARY KEY, branch_id INT NOT NULL, name VARCHAR(160) NOT NULL, UNIQUE(branch_id,name), FOREIGN KEY(branch_id) REFERENCES branches(id)",
  racks:
    "id INT AUTO_INCREMENT PRIMARY KEY, warehouse_id INT NOT NULL, rack VARCHAR(80) NOT NULL, shelf VARCHAR(80) NOT NULL, UNIQUE(warehouse_id,rack,shelf), FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)",
  batch_controls:
    "batch_id INT PRIMARY KEY, rack_id INT NOT NULL, reserved INT NOT NULL CHECK(reserved>=0), damaged INT NOT NULL CHECK(damaged>=0), disposition ENUM('Available','Quarantine','Recall') NOT NULL, revision INT NOT NULL, FOREIGN KEY(batch_id) REFERENCES batches(id), FOREIGN KEY(rack_id) REFERENCES racks(id)",
  sale_branches:
    "sale_id INT PRIMARY KEY,branch_id INT NOT NULL, FOREIGN KEY(sale_id) REFERENCES sales(id), FOREIGN KEY(branch_id) REFERENCES branches(id)",
  sale_medicines:
    "sale_id INT NOT NULL,product_id INT NOT NULL,sku VARCHAR(100) NOT NULL,name VARCHAR(250) NOT NULL,brand VARCHAR(250) NOT NULL,formula CHAR(64),composition TEXT,PRIMARY KEY(sale_id,product_id),FOREIGN KEY(sale_id) REFERENCES sales(id),FOREIGN KEY(product_id) REFERENCES products(id)",
  manufacturers: name,
  dosage_forms: name,
  routes: name,
  release_types: name,
  ingredients:
    "id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(160) COLLATE utf8mb4_bin NOT NULL, salt VARCHAR(160) COLLATE utf8mb4_bin NOT NULL, UNIQUE(name,salt)",
  ingredient_aliases:
    "ingredient_id INT NOT NULL, alias VARCHAR(160) COLLATE utf8mb4_bin NOT NULL, PRIMARY KEY(ingredient_id,alias), FOREIGN KEY(ingredient_id) REFERENCES ingredients(id)",
  medicine_specs:
    "product_id INT PRIMARY KEY,manufacturer_id INT NOT NULL,form_id INT NOT NULL,route_id INT NOT NULL,release_id INT NOT NULL, characteristics VARCHAR(250) NOT NULL, drap VARCHAR(120) NOT NULL, policy ENUM('Blocked','Review','Prescriber') NOT NULL, formula CHAR(64) NOT NULL, INDEX(formula), FOREIGN KEY(product_id) REFERENCES products(id), FOREIGN KEY(manufacturer_id) REFERENCES manufacturers(id), FOREIGN KEY(form_id) REFERENCES dosage_forms(id), FOREIGN KEY(route_id) REFERENCES routes(id), FOREIGN KEY(release_id) REFERENCES release_types(id)",
  medicine_ingredients:
    "product_id INT NOT NULL, ingredient_id INT NOT NULL, strength VARCHAR(32) NOT NULL, unit VARCHAR(20) NOT NULL, denominator VARCHAR(32) NOT NULL, per_unit VARCHAR(24) NOT NULL, PRIMARY KEY(product_id,ingredient_id), FOREIGN KEY(product_id) REFERENCES products(id), FOREIGN KEY(ingredient_id) REFERENCES ingredients(id)",
  pack_units:
    "product_id INT PRIMARY KEY, base_unit VARCHAR(24) NOT NULL, units_per_strip INT NOT NULL, strips_per_box INT NOT NULL, FOREIGN KEY(product_id) REFERENCES products(id)",
  medicine_fills:
    "product_id INT PRIMARY KEY,fill_amount VARCHAR(32) NOT NULL,fill_unit VARCHAR(12) NOT NULL, FOREIGN KEY(product_id) REFERENCES products(id)",
  medicine_prices:
    "id INT AUTO_INCREMENT PRIMARY KEY, product_id INT NOT NULL, price BIGINT NOT NULL, created VARCHAR(30) NOT NULL, FOREIGN KEY(product_id) REFERENCES products(id)",
  medicine_verifications:
    "id INT AUTO_INCREMENT PRIMARY KEY,product_id INT NOT NULL,user_id INT NOT NULL,created VARCHAR(30) NOT NULL,source_ref VARCHAR(250) NOT NULL,verified TINYINT NOT NULL,formula CHAR(64) NOT NULL, FOREIGN KEY(product_id) REFERENCES products(id), FOREIGN KEY(user_id) REFERENCES users(id), INDEX(product_id,id)",
  substitution_approvals: `id INT AUTO_INCREMENT PRIMARY KEY, created VARCHAR(30) NOT NULL, branch_id INT NOT NULL, salesperson_id INT NOT NULL, pharmacist_id INT, requested_id INT NOT NULL, replacement_id INT NOT NULL, requested_price BIGINT NOT NULL,replacement_price BIGINT NOT NULL,quantity INT NOT NULL, reason VARCHAR(250) NOT NULL, decision_note VARCHAR(250) NOT NULL DEFAULT '', prescriber_ref VARCHAR(160) NOT NULL DEFAULT '', status ENUM('Pending','Approved','Rejected','Invalidated','Dispensed') NOT NULL, decided VARCHAR(30), valid_until BIGINT NOT NULL, sale_id INT, snapshot CHAR(64) NOT NULL, FOREIGN KEY(branch_id) REFERENCES branches(id), FOREIGN KEY(salesperson_id) REFERENCES users(id), FOREIGN KEY(pharmacist_id) REFERENCES users(id), FOREIGN KEY(requested_id) REFERENCES products(id), FOREIGN KEY(replacement_id) REFERENCES products(id), FOREIGN KEY(sale_id) REFERENCES sales(id), INDEX(status,branch_id)`,
  medicine_searches:
    "id INT AUTO_INCREMENT PRIMARY KEY,created VARCHAR(30) NOT NULL, branch_id INT NOT NULL, user_id INT NOT NULL, product_id INT, term VARCHAR(160) NOT NULL, unavailable TINYINT NOT NULL, FOREIGN KEY(branch_id) REFERENCES branches(id), FOREIGN KEY(user_id) REFERENCES users(id), FOREIGN KEY(product_id) REFERENCES products(id), INDEX(branch_id,created),INDEX(user_id,id)",
  lost_sales:
    "id INT AUTO_INCREMENT PRIMARY KEY,created VARCHAR(30) NOT NULL,branch_id INT NOT NULL,user_id INT NOT NULL,product_id INT,term VARCHAR(160) NOT NULL, quantity INT NOT NULL,FOREIGN KEY(branch_id) REFERENCES branches(id), FOREIGN KEY(user_id) REFERENCES users(id), FOREIGN KEY(product_id) REFERENCES products(id), INDEX(branch_id,created)",
};
export const finderTables = Object.keys(finderSchema);
export async function defaultLocation(db) {
  await db.query("INSERT IGNORE INTO branches VALUES (1,'Main')");
  await db.query("INSERT IGNORE INTO warehouses VALUES (1,1,'Main')");
  await db.query(
    "INSERT IGNORE INTO racks VALUES (1,1,'Unassigned','Unassigned')",
  );
}
