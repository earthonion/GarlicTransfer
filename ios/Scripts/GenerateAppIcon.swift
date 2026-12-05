import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

// Convert the original Windows artwork to an opaque iOS marketing icon.
let source = URL(fileURLWithPath: "Branding/WindowsIcon.png")
let output = URL(fileURLWithPath: "App/Assets.xcassets/AppIcon.appiconset/AppIcon.png")
guard let reader = CGImageSourceCreateWithURL(source as CFURL, nil),
      let image = CGImageSourceCreateImageAtIndex(reader, 0, nil),
      let space = CGColorSpace(name: CGColorSpace.sRGB),
      let canvas = CGContext(data: nil, width: 1024, height: 1024, bitsPerComponent: 8,
                             bytesPerRow: 0, space: space,
                             bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else {
    fatalError("Cannot load or render Windows icon")
}
canvas.setFillColor(red: 23.0/255, green: 38.0/255, blue: 54.0/255, alpha: 1)
canvas.fill(CGRect(x: 0, y: 0, width: 1024, height: 1024))
canvas.interpolationQuality = .high
canvas.draw(image, in: CGRect(x: 0, y: 0, width: 1024, height: 1024))
guard let rendered = canvas.makeImage(),
      let writer = CGImageDestinationCreateWithURL(output as CFURL, UTType.png.identifier as CFString, 1, nil) else {
    fatalError("Cannot write iOS icon")
}
CGImageDestinationAddImage(writer, rendered, nil)
guard CGImageDestinationFinalize(writer) else { fatalError("Icon output failed") }
guard let check = CGImageSourceCreateWithURL(output as CFURL, nil),
      let png = CGImageSourceCreateImageAtIndex(check, 0, nil),
      png.width == 1024, png.height == 1024,
      [.none, .noneSkipFirst, .noneSkipLast].contains(png.alphaInfo) else {
    fatalError("Generated icon must be 1024 x 1024 and opaque")
}
print("Verified original Windows artwork rendered as opaque 1024 x 1024 iOS icon")
