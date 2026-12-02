function mat4_ortho(out, left, right, bottom, top, near, far) {
    const lr = 1 / (left - right);
    const bt = 1 / (bottom - top);
    const nf = 1 / (near - far);

    out[0] = -2 * lr;
    out[1] = 0;
    out[2] = 0;
    out[3] = 0;
    out[4] = 0;
    out[5] = -2 * bt;
    out[6] = 0;
    out[7] = 0;
    out[8] = 0;
    out[9] = 0;
    out[10] = 2 * nf;
    out[11] = 0;
    out[12] = (left + right) * lr;
    out[13] = (top + bottom) * bt;
    out[14] = (far + near) * nf;
    out[15] = 1;

    return out;
}

// Takes expanded scalar versions of eye, center, and up vectors
// Doesnt use Vector2D3D at all
// There are no allocations per call
function mat4_lookAt(out, eyeX, eyeY, eyeZ, centerX, centerY, centerZ, upX, upY, upZ) {
    // Forward vector (z-axis): eye - center, then normalize
    let zAxisX = eyeX - centerX;
    let zAxisY = eyeY - centerY;
    let zAxisZ = eyeZ - centerZ;
    let magnitude = Math.sqrt(zAxisX * zAxisX + zAxisY * zAxisY + zAxisZ * zAxisZ);
    if (magnitude == 0) throw new Error("Cannot normalize a zero vector");
    zAxisX /= magnitude;
    zAxisY /= magnitude;
    zAxisZ /= magnitude;

    // Right vector (x-axis): up x zAxis, then normalize
    let xAxisX = upY * zAxisZ - upZ * zAxisY;
    let xAxisY = upZ * zAxisX - upX * zAxisZ;
    let xAxisZ = upX * zAxisY - upY * zAxisX;
    magnitude = Math.sqrt(xAxisX * xAxisX + xAxisY * xAxisY + xAxisZ * xAxisZ);
    if (magnitude == 0) throw new Error("Cannot normalize a zero vector");
    xAxisX /= magnitude;
    xAxisY /= magnitude;
    xAxisZ /= magnitude;

    // True up vector (y-axis): zAxis x xAxis
    const yAxisX = zAxisY * xAxisZ - zAxisZ * xAxisY;
    const yAxisY = zAxisZ * xAxisX - zAxisX * xAxisZ;
    const yAxisZ = zAxisX * xAxisY - zAxisY * xAxisX;

    out[0] = xAxisX;
    out[1] = yAxisX;
    out[2] = zAxisX;
    out[3] = 0;
    out[4] = xAxisY;
    out[5] = yAxisY;
    out[6] = zAxisY;
    out[7] = 0;
    out[8] = xAxisZ;
    out[9] = yAxisZ;
    out[10] = zAxisZ;
    out[11] = 0;
    out[12] = -(xAxisX * eyeX + xAxisY * eyeY + xAxisZ * eyeZ);
    out[13] = -(yAxisX * eyeX + yAxisY * eyeY + yAxisZ * eyeZ);
    out[14] = -(zAxisX * eyeX + zAxisY * eyeY + zAxisZ * eyeZ);
    out[15] = 1;

    return out;
}
