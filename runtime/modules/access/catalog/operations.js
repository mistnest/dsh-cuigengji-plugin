import { defineOperations, read, write } from "../../../platform/tools/definition.js";
import { workspaceOperations } from "../../workspace/operations/catalog.js";
import { petOperations } from "../../author-ui/desktop/operations.js";
import { usageOperations } from "../../usage/reports/operations.js";
import { libraryOperations, workspaceDataOperations, maintenanceOperations } from "../../library/roots/operations.js";
import { externalOperations } from "../../collaboration/grants/operations.js";
const OPERATIONS = Object.freeze([
  ...defineOperations("updates", [read("updates.status"), read("updates.check"), read("updates.notes"), write("updates.apply"), write("updates.cancel")]),
  ...workspaceOperations,
  ...petOperations,
  ...defineOperations("standalone", [write("standalone.open")]),
  ...defineOperations("composer", [write("composer.quote.push"), read("composer.quote.pull")]),
  ...usageOperations,
  ...libraryOperations,
  ...workspaceDataOperations,
  ...maintenanceOperations,
  ...externalOperations
]);
export {
  OPERATIONS
};
