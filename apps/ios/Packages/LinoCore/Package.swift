// swift-tools-version: 6.0
import PackageDescription

// Paquete puro: solo Foundation y stdlib. Compila y prueba en Linux y en Apple.
// Las plataformas usan cadenas porque `.v26` no existe en PackageDescription 6.0 y 6.1.
let package = Package(
    name: "LinoCore",
    platforms: [.iOS("26.0"), .macOS("15.0")],
    products: [
        .library(name: "LinoCore", targets: ["LinoCore"]),
    ],
    targets: [
        .target(name: "LinoCore"),
        .testTarget(
            name: "LinoCoreTests",
            dependencies: ["LinoCore"],
            resources: [.process("Fixtures")]
        ),
    ]
)
