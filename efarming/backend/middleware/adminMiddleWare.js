import jwt from 'jsonwebtoken'


export const adminMiddleWare = async (req, res, next) => {
    try {
        let token;

        // First check Authorization header
        const authHeader = req.headers.authorization;

        if (authHeader && authHeader.startsWith('Bearer ')) {
            token = authHeader.split(' ')[1];
        }

        // Fallback to cookie
        if (!token && req.cookies) {
            token = req.cookies.token;
        }

        if (!token) {
            return res.status(401).json({
                message: "No token provided"
            });
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        req.admin = decoded;
        req.isAdmin = true;

        next();

    } catch (error) {
        console.log("Admin middleware error:", error.message);

        return res.status(401).json({
            message: "Invalid or expired token"
        });
    }
};