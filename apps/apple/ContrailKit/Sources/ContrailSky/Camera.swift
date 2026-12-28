import Foundation

/// The one camera of the sky: it stands on the ground and looks up, and it can turn on its heel. Its own directions are
/// across to the right, up, and away from the viewer. Clouds and trails lie on flat layers overhead, each one unit up in
/// its own measure, and a place on a layer is [east, north], so that it stays where it is while the camera turns.
enum Camera {
    /// How far up it looks.
    static let tilt = 25.8 * Double.pi / 180
    /// Half the height of the picture, one unit in front of the lens.
    static let half = tan(28 * Double.pi / 180)
    static let up = sin(tilt), level = cos(tilt)
    /// How far up from the foot of the picture the horizon lies, as a share of its height.
    static let horizon = 0.5 - up / level / (2 * half)

    /// The direction a point of the picture looks in. x and y run from 0 to 1, from the top left.
    static func ray(_ x: Double, _ y: Double, _ aspect: Double) -> Vector3 {
        let across = (2 * x - 1) * half * aspect, height = (1 - 2 * y) * half
        let direction = Vector3(across, up + height * level, level - height * up)
        return direction / length(direction)
    }

    /// A direction from a bearing (0 is straight ahead, positive to the right) and a height above the horizon, in radians.
    static func towards(_ bearing: Double, _ height: Double) -> Vector3 {
        Vector3(cos(height) * sin(bearing), sin(height), cos(height) * cos(bearing))
    }

    /// Where a point of the picture meets a layer overhead: across, and away.
    static func onLayer(_ point: Vector2, _ aspect: Double) -> Vector2 {
        let direction = ray(point.x, point.y, aspect)
        return Vector2(direction.x / direction.y, direction.z / direction.y)
    }

    // `turn` is [cosine, sine] of the bearing the camera looks along, counted from north through east.
    static func toWorld(_ place: Vector2, _ turn: Vector2) -> Vector2 {
        Vector2(place.x * turn.x + place.y * turn.y, place.y * turn.x - place.x * turn.y)
    }
    static func toCamera(_ place: Vector2, _ turn: Vector2) -> Vector2 {
        Vector2(place.x * turn.x - place.y * turn.y, place.x * turn.y + place.y * turn.x)
    }

    /// Where a place on a layer lands in the picture, 0 to 1 from the top left. Nothing when it is behind the camera.
    static func layerSpot(_ place: Vector2, _ aspect: Double) -> Vector2? {
        let depth = up + place.y * level
        if depth < 1e-4 { return nil }
        return Vector2(0.5 + place.x / depth / (2 * half * aspect), 0.5 - (level - place.y * up) / depth / (2 * half))
    }
}
