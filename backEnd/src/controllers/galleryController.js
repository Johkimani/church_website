import { db as pool } from "../Configs/dbConfig.js";
import logger from "../logger/winston.js";

/**
 * Fetch generic gallery images
 * Access: Public for teasers, Protected with Jumuiya-filtering for full gallery
 */
export const getGallery = async (req, res) => {
    try {
        const user = req.user;
        const { module_id: filterModule } = req.query;

        // Proximity Algorithm: Find photos taken within +/- 3 days of today's MM-DD (Anniversaries)
        const today = new Date();
        const startDay = new Date(today);
        startDay.setDate(today.getDate() - 3);
        const endDay = new Date(today);
        endDay.setDate(today.getDate() + 3);

        const anniversaryCondition = `
            (EXTRACT(MONTH FROM upload_date) = ${today.getMonth() + 1} 
             AND EXTRACT(DAY FROM upload_date) BETWEEN ${startDay.getDate()} AND ${endDay.getDate()})
        `;

        let query = `
            SELECT *, 
            (${anniversaryCondition}) as is_anniversary
            FROM hub_gallery 
            WHERE moderation_status = 'Approved'
        `;
        let params = [];

        // PARISH-OWNED MODULES: content posted by the CSA OS to the main gallery.
        // Anything else (a jumuiya UUID or a community slug such as 'choir') is
        // owned by that community's own officials and is only ever served through
        // the explicit ?module_id=… lookup below — never from the main gallery.
        const PARISH_MODULES = ['general', 'csa_main'];

        // If a specific module_id is requested (jumuiya gallery or admin dashboard),
        // return ALL categories for that module — no category restriction.
        if (filterModule) {
            query += ' AND module_id = $1';
            params.push(filterModule);
        } else {
            // Main gallery. Community/jumuiya photos must never appear here, for
            // ANY role — including admins. Otherwise a CSA OS browsing the main
            // gallery would be shown (and appear to own) another group's photos.
            const roles = user?.role ? (Array.isArray(user.role) ? user.role : [user.role]) : [];
            const isAdmin = roles.some((r) =>
              ["csa_chair", "os", "jumuiya_coordinator", "admin", "superadmin", "project_manager"].includes(String(r).toLowerCase().trim())
            );

            if (isAdmin) {
                // Admins still see every parish-wide category they manage
                // (Hero Slider, gallery-grid, teaser, general)…
                query += ` AND module_id IN (${PARISH_MODULES.map((_, i) => `$${i + 1}`).join(', ')})`;
                params.push(...PARISH_MODULES);
            } else {
                // …everyone else only sees the public parish gallery.
                query += " AND (category = 'general' OR category IS NULL)";
                query += ` AND module_id IN (${PARISH_MODULES.map((_, i) => `$${i + 1}`).join(', ')})`;
                params.push(...PARISH_MODULES);
            }
        }

        query += ' ORDER BY upload_date DESC';
        
        const result = await pool.query(query, params);
        
        // Add Seasonal Theme metadata for the frontend
        const now = new Date();
        const month = now.getMonth(); // 0-11
        let activeTheme = 'default';
        
        if (month === 11) activeTheme = 'Christmas';
        else if (month === 10) activeTheme = 'Harvest';
        else if (month === 2 || month === 3) activeTheme = 'Lent';

        res.json({
            items: result.rows,
            theme: activeTheme,
            userContext: user ? { jumuiyaId: user.jumuiya_id } : null
        });
    } catch (error) {
        logger.error(`[GalleryController] Error: ${error.message}`);
        res.status(500).json({ error: "Failed to load gallery data" });
    }
};

/**
 * Fetch only spotlight images for the landing page teaser
 */
export const getGalleryTeaser = async (_req, res) => {
    try {
        // Landing-page teaser: parish-wide content only. Spotlight photos that
        // belong to a jumuiya/community are shown on that community's own page.
        const query = `
            SELECT * FROM hub_gallery 
            WHERE (is_spotlight = TRUE OR category = 'teaser')
            AND moderation_status = 'Approved' 
            AND module_id IN ('general', 'csa_main')
            ORDER BY upload_date DESC 
            LIMIT 6
        `;
        const result = await pool.query(query);
        res.json(result.rows);
    } catch (error) {
        logger.error(`[GalleryController Teaser] Error: ${error.message}`);
        res.status(500).json({ error: "Failed to load gallery teaser" });
    }
};

export const deleteGalleryItem = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await pool.query(
            "DELETE FROM hub_gallery WHERE id = $1 RETURNING *",
            [id]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: "Gallery item not found" });
        }
        res.json({ message: "Deleted successfully", item: result.rows[0] });
    } catch (error) {
        logger.error(`[GalleryController] Delete error: ${error.message}`);
        res.status(500).json({ error: "Failed to delete gallery item" });
    }
};

export const updateGalleryItem = async (req, res) => {
    try {
        const { id } = req.params;
        const { event_name, description, module_id, category } = req.body;
        const query = `
            UPDATE hub_gallery
            SET event_name = COALESCE($1, event_name),
                description = COALESCE($2, description),
                module_id = COALESCE($3, module_id),
                category = COALESCE($4, category)
            WHERE id = $5
            RETURNING *
        `;
        const result = await pool.query(query, [event_name, description, module_id, category, id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: "Gallery item not found" });
        }
        res.json(result.rows[0]);
    } catch (error) {
        logger.error(`[GalleryController] Update error: ${error.message}`);
        res.status(500).json({ error: "Failed to update gallery item" });
    }
};

export const uploadToGallery = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: "No file uploaded" });

        const { eventName, description, moduleId, publicId, category } = req.body;
        const imageUrl = req.file.path; // Cloudinary URL from multer-storage-cloudinary

        const query = `
            INSERT INTO hub_gallery (module_id, image_url, description, event_name, public_id, category, moderation_status)
            VALUES ($1, $2, $3, $4, $5, $6, 'Approved')
            RETURNING *
        `;
        const values = [moduleId || req.galleryTargetModuleId || 'general', imageUrl, description || '', eventName || 'Untitled Event', publicId || '', category || 'general'];

        const result = await pool.query(query, values);
        res.status(201).json(result.rows[0]);
    } catch (error) {
        logger.error(`[GalleryController Upload] Error: ${error.message}`);
        res.status(500).json({ error: "Failed to save photo to gallery" });
    }
};

/**
 * Add a gallery item directly (image URL, or a file uploaded alongside the
 * request). Always write the owning module_id so community photos can never
 * land in the parish gallery by default.
 */
export const createGalleryItem = async (req, res) => {
    try {
        const { eventName, event_name, description, moduleId, module_id, category, image_url, publicId } = req.body;
        const imageUrl = req.file?.path || image_url; // Cloudinary URL from multer-storage-cloudinary
        if (!imageUrl) {
            return res.status(400).json({ error: "An image is required" });
        }

        const query = `
            INSERT INTO hub_gallery (module_id, image_url, description, event_name, public_id, category, moderation_status)
            VALUES ($1, $2, $3, $4, $5, $6, 'Approved')
            RETURNING *
        `;
        const values = [
            moduleId || module_id || req.galleryTargetModuleId || 'general',
            imageUrl,
            description || '',
            eventName || event_name || 'Untitled Event',
            publicId || '',
            category || 'general',
        ];

        const result = await pool.query(query, values);
        res.status(201).json(result.rows[0]);
    } catch (error) {
        logger.error(`[GalleryController Create] Error: ${error.message}`);
        res.status(500).json({ error: "Failed to add photo to gallery" });
    }
};

/**
 * Add a comment/reflection to a specific memory
 */
export const addComment = async (req, res) => {
    try {
        const { galleryId, comment } = req.body;
        const user = req.user;

        const query = `
            INSERT INTO hub_gallery_comments (gallery_id, user_id, user_name, comment)
            VALUES ($1, $2, $3, $4)
            RETURNING *
        `;
        const result = await pool.query(query, [galleryId, user.id, user.firstName, comment]);
        res.status(201).json(result.rows[0]);
    } catch (error) {
        logger.error(`[GalleryController Comment] Error: ${error.message}`);
        res.status(500).json({ error: "Failed to add comment" });
    }
};

/**
 * Add an emoji reaction to a specific memory
 */
export const addReaction = async (req, res) => {
    try {
        const { galleryId, emoji } = req.body;
        const user = req.user;

        const query = `
            INSERT INTO hub_gallery_reactions (gallery_id, user_id, emoji)
            VALUES ($1, $2, $3)
            RETURNING *
        `;
        const result = await pool.query(query, [galleryId, user.id, emoji]);
        res.status(201).json(result.rows[0]);
    } catch (error) {
        logger.error(`[GalleryController Reaction] Error: ${error.message}`);
        res.status(500).json({ error: "Failed to add reaction" });
    }
};
