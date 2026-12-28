// Made by apps/apple/scripts/sky-shader.mjs, together with Sky.metal.

/// The numbers that each shader is given: their names, how many float4 each takes, and the pictures it looks at, all in
/// the order in which Sky.metal has them.
enum ShaderNumbers {
    static let sky: [(String, Int)] = [("uRes", 1), ("uTan", 1), ("uCam", 1), ("uTurn", 1), ("uSunFlat", 1), ("uLightLay", 1), ("uUnit", 1), ("uSky", 5), ("uGround", 1), ("uGlow", 1), ("uSunCol", 1), ("uSunDisc", 1), ("uLowLit", 1), ("uLowShade", 1), ("uHighLit", 1), ("uHighShade", 1), ("uMoonX", 1), ("uMoonY", 1), ("uFlash", 1), ("uStarX", 1), ("uStarY", 1), ("uStarZ", 1), ("uSun", 1), ("uSunLook", 1), ("uGlowLook", 1), ("uMoon", 1), ("uMoonLook", 1), ("uLight", 1), ("uCloud", 1), ("uHeap", 1), ("uWet", 1), ("uDrift", 1), ("uDrift2", 1), ("uTime", 1), ("uNight", 1)]
    static let skyPictures = ["uNoise", "uMoonTex", "uShape"]
    static let smaller: [(String, Int)] = [("uStep", 1)]
    static let smallerPictures = ["uFrom"]
    static let blur: [(String, Int)] = [("uStep", 1), ("uSpread", 1)]
    static let blurPictures = ["uFrom"]
    static let show: [(String, Int)] = [("uMix", 1), ("uHeight", 1)]
    static let showPictures = ["uOld", "uNew"]
    static let wet: [(String, Int)] = [("uMix", 1), ("uRes", 1), ("uLean", 1), ("uInk", 1), ("uSheet", 2), ("uHeight", 1)]
    static let wetPictures = ["uOld", "uNew", "uFall"]
    static let trail: [(String, Int)] = [("uShow", 1), ("uTrail", 1), ("uShade", 1), ("uView", 1), ("uTurn", 1), ("uHeight", 1)]
    static let trailPictures = ["uNoise", "uNew"]
    static let dot: [(String, Int)] = [("uShow", 1), ("uRes", 1), ("uHeight", 1)]
    static let dotPictures = ["uNew"]
    static let pane: [(String, Int)] = [("uShow", 1), ("uPane", 1), ("uRound", 1), ("uRes", 1), ("uHeight", 1)]
    static let panePictures = ["uOld", "uNew"]
}
