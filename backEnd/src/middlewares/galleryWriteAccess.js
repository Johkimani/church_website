import { db } from "../Configs/dbConfig.js";
import { canAccessCommunityModule } from "./communityScopes.js";

const PARISH_MODULES = new Set(["general", "csa_main"]);
const PARISH_WRITE_ROLES = new Set([
  "csa_chair",
  "csa_vice_chair",
  "csa_secretary",
  "os",
  "admin",
  "superadmin",
  "project_manager",
]);
const GLOBAL_COMMUNITY_WRITE_ROLES = new Set([
  "admin",
  "superadmin",
  "os",
  "csa_chair",
  "csa_vice_chair",
  "csa_secretary",
  "jumuiya_coordinator",
  "assistant_jumuiya_coordinator",
  "project_manager",
]);
const JUMUIYA_OFFICIAL_ROLES = new Set([
  "jumuiya_chairperson",
  "jumuiya_vice_chairperson",
  "jumuiya_os",
  "jumuiya_secretary",
  "jumuiya_liturgist",
]);

const getRoles = (req) => {
  const roles = Array.isArray(req.user?.role)
    ? req.user.role
    : req.user?.role ? [req.user.role] : [];
  return roles.map((role) => String(role).toLowerCase().trim());
};

const normalizeModuleId = (value) => String(value ?? "").toLowerCase().trim();
const normalizeModuleAlias = (value) => normalizeModuleId(value).replace(/[_\s]+/g, "-");
const normalizeId = (value) => String(value ?? "").toLowerCase().trim();

async function resolveJumuiyaId(value) {
  if (!value) return null;
  const { rows } = await db.query(
    `SELECT group_id::text AS id
       FROM sub_groups
      WHERE LOWER(group_id::text) = LOWER($1)
         OR LOWER(slug) = LOWER($1)
         OR LOWER(name) = LOWER($1)
      LIMIT 1`,
    [String(value)]
  );
  return rows[0]?.id || null;
}

async function canWriteModule(req, moduleId) {
  const roles = getRoles(req);
  const normalizedModule = normalizeModuleId(moduleId);

  if (PARISH_MODULES.has(normalizedModule)) {
    return roles.some((role) => PARISH_WRITE_ROLES.has(role));
  }
  if (roles.includes("project_manager")) return true;

  // Known choir/youth/community modules use their existing module-to-official
  // role map, including the caller's community-specific official roles.
  if (["choir", "dancers", "charismatic", "st-francis", "mentorship", "youth"].includes(normalizeModuleAlias(moduleId))) {
    return canAccessCommunityModule(req, moduleId);
  }

  // Jumuiya gallery rows use a sub_groups UUID (or, for older clients, a slug).
  // Global CSA/community administrators can moderate any group; local officials
  // can only write to the group recorded on their authenticated session.
  if (roles.some((role) => GLOBAL_COMMUNITY_WRITE_ROLES.has(role))) return true;
  if (!roles.some((role) => JUMUIYA_OFFICIAL_ROLES.has(role))) return false;
  if (!req.user?.jumuiya_id) return false;

  if (normalizeId(moduleId) === normalizeId(req.user.jumuiya_id)) return true;
  const [targetId, callerId] = await Promise.all([
    resolveJumuiyaId(moduleId),
    resolveJumuiyaId(req.user.jumuiya_id),
  ]);
  return Boolean(targetId && callerId && targetId === callerId);
}

/**
 * API-level authorization for gallery writes. Multipart upload routes run this
 * once before multer using x-gallery-module-id (so unauthorized files are not
 * sent to cloud storage), and again after multer to verify the body matches.
 */
export const requireGalleryWriteAccess = (fixedModuleId = null) => async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, message: "Authentication required" });
    }

    let existingModuleId = null;
    if (req.params.id) {
      const { rows } = await db.query(
        "SELECT module_id FROM hub_gallery WHERE id = $1 LIMIT 1",
        [req.params.id]
      );
      if (!rows.length) return res.status(404).json({ success: false, message: "Resource not found" });
      existingModuleId = rows[0].module_id;
    }

    const requestedModuleId = fixedModuleId
      || req.headers["x-gallery-module-id"]
      || req.query.module_id
      || req.body?.moduleId
      || req.body?.module_id
      || existingModuleId
      || "general";

    if (fixedModuleId && (
      (req.body?.moduleId || req.body?.module_id)
        && normalizeModuleAlias(req.body.moduleId || req.body.module_id) !== normalizeModuleAlias(fixedModuleId)
      || req.headers["x-gallery-module-id"]
        && normalizeModuleAlias(req.headers["x-gallery-module-id"]) !== normalizeModuleAlias(fixedModuleId)
    )) {
      return res.status(404).json({ success: false, message: "Resource not found" });
    }

    // When updating, access to the existing owner and the requested new owner
    // is required; a module_id change cannot be used to take over another file.
    const modulesToAuthorize = new Set([requestedModuleId]);
    if (existingModuleId) modulesToAuthorize.add(existingModuleId);

    for (const moduleId of modulesToAuthorize) {
      if (!(await canWriteModule(req, moduleId))) {
        return res.status(404).json({ success: false, message: "Resource not found" });
      }
    }

    // Multipart requests must declare the destination in a header before multer
    // runs. After parsing, ensure that header and form body still agree.
    const headerModuleId = req.headers["x-gallery-module-id"];
    const bodyModuleId = req.body?.moduleId || req.body?.module_id;
    if (headerModuleId && bodyModuleId && normalizeModuleAlias(headerModuleId) !== normalizeModuleAlias(bodyModuleId)) {
      return res.status(404).json({ success: false, message: "Resource not found" });
    }
    if (headerModuleId && req.files && !bodyModuleId && !fixedModuleId) {
      return res.status(400).json({ success: false, message: "Gallery module form field required" });
    }
    if (!headerModuleId && req.is("multipart/form-data") && !fixedModuleId) {
      return res.status(400).json({ success: false, message: "Gallery module header required" });
    }

    if (!normalizeModuleId(requestedModuleId)) {
      return res.status(400).json({ success: false, message: "Gallery module required" });
    }

    req.galleryTargetModuleId = requestedModuleId;
    next();
  } catch {
    return res.status(404).json({ success: false, message: "Resource not found" });
  }
};
