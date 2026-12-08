import { Router } from "express";
import { getGallery, uploadToGallery, createGalleryItem, getGalleryTeaser, addComment, addReaction, deleteGalleryItem, updateGalleryItem } from "../../controllers/galleryController.js";
import { uploadMiddleware } from "../../middlewares/uploadMiddleware.js";
import verifyToken from "../../middlewares/Tokens.js";
import optionalVerifyToken from "../../middlewares/optionalVerifyToken.js";
import { requireGalleryWriteAccess } from "../../middlewares/galleryWriteAccess.js";

const router = Router();

// Public teaser (No login required)
router.get("/gallery/teaser", getGalleryTeaser);

// Full gallery (Optional token for Jumuiya-based filtering)
router.get("/hub-gallery", optionalVerifyToken, getGallery); 

// Social interactions
router.post("/hub-gallery/comment", verifyToken, addComment);
router.post("/hub-gallery/reaction", verifyToken, addReaction);

// Generic and specific upload/fetch
router.get("/choir/gallery", getGallery);
router.post("/choir/gallery", verifyToken, requireGalleryWriteAccess("choir"), uploadMiddleware, requireGalleryWriteAccess("choir"), uploadToGallery);
router.post("/hub-gallery/upload", verifyToken, requireGalleryWriteAccess(), uploadMiddleware, requireGalleryWriteAccess(), uploadToGallery);
// Add an item (uploaded file and/or image URL) to a specific gallery
router.post("/hub-gallery", verifyToken, requireGalleryWriteAccess(), uploadMiddleware, requireGalleryWriteAccess(), createGalleryItem);

// Mutations are scoped to the gallery module that owns the item.
router.delete("/hub-gallery/:id", verifyToken, requireGalleryWriteAccess(), deleteGalleryItem);
router.patch("/hub-gallery/:id", verifyToken, requireGalleryWriteAccess(), updateGalleryItem);

export default router;
