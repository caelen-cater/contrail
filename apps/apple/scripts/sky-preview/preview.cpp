// Paints one frame of the sky with the processor, from what `contrail-probe sky` has written. See preview.sh.
#include "sky.inc"
#include <cstdio>
#include <fstream>
#include <functional>
#include <map>
#include <string>
#include <thread>
#include <vector>

struct Picture { int width = 0, height = 0, parts = 4; std::vector<uint8_t> pixels;
    texture2d<float> texture() const { return {pixels.data(), width, height, parts}; } };

static uint8_t byte(float v) { return uint8_t(clamp(v, 0, 1) * 255 + .5f); }

static void rows(int height, const std::function<void(int)> &row) {
    std::vector<std::thread> workers;
    int count = std::min(3u, std::max(1u, std::thread::hardware_concurrency()));
    for (int w = 0; w < count; w++) workers.emplace_back([=] { for (int y = w; y < height; y += count) row(y); });
    for (auto &worker : workers) worker.join();
}

/// Everything in the file: named lists of numbers and of bytes.
struct Given {
    std::map<std::string, std::vector<float>> numbers;
    std::map<std::string, Picture> pictures;
    explicit Given(const char *path) {
        std::ifstream in(path, std::ios::binary);
        std::string kind, name;
        size_t count;
        while (in >> kind >> name >> count) {
            if (kind == "numbers") { auto &list = numbers[name]; list.resize(count); in.get(); in.read((char *)list.data(), count * 4); }
            else { auto &p = pictures[name]; in >> p.width >> p.height; p.parts = count / (p.width * p.height); p.pixels.resize(count); in.get(); in.read((char *)p.pixels.data(), count); }
        }
    }
    template <class T> const T &as(const std::string &name) const {
        const auto &list = numbers.at(name);
        if (list.size() * 4 != sizeof(T)) { fprintf(stderr, "%s has %zu numbers and the shader wants %zu\n", name.c_str(), list.size(), sizeof(T) / 4); exit(1); }
        return *(const T *)list.data();
    }
};

int main(int, char **argv) {
    Given given(argv[1]);
    const int width = int(given.numbers.at("size")[0]), height = int(given.numbers.at("size")[1]);
    Picture sky{width, height, 4, std::vector<uint8_t>(size_t(width) * height * 4)};
    auto noise = given.pictures.at("noise").texture(), shape = given.pictures.at("shape").texture(), moon = given.pictures.at("moon").texture();
    const auto &numbers = given.as<SkyNumbers>("sky");
    rows(height, [&](int y) {
        for (int x = 0; x < width; x++) {
            SkySeen in;
            in.place = float4{x + .5f, y + .5f, 0, 1};
            float4 c = sky_fragment(in, numbers, noise, moon, shape);
            for (int k = 0; k < 4; k++) sky.pixels[size_t(y * width + x) * 4 + k] = byte(c[k]);
        }
    });

    // the display, whose first row is its top
    std::vector<float4> out(size_t(width) * height);
    auto seen = sky.texture();
    const bool falls = given.pictures.count("fall");
    rows(height, [&](int y) {
        for (int x = 0; x < width; x++) {
            float2 at = float2{(x + .5f) / width, 1 - (y + .5f) / height};
            float4 place = float4{x + .5f, y + .5f, 0, 1};
            if (falls) { WetSeen in; in.place = place; in.vAt = at; out[size_t(y * width + x)] = wet_fragment(in, given.as<WetNumbers>("wet"), seen, seen, given.pictures.at("fall").texture()); }
            else { ShowSeen in; in.place = place; in.vAt = at; out[size_t(y * width + x)] = show_fragment(in, given.as<ShowNumbers>("show"), seen, seen); }
        }
    });
    auto blend = [&](int x, int y, float4 c) { auto &d = out[size_t(y * width + x)]; d = c + d * (1 - c.w); };
    /// One triangle: the numbers of its corners are mixed as a graphics card does it, by how deep each lies.
    auto triangle = [&](auto a, auto b, auto c, auto mixed) {
        decltype(a) corners[3] = {a, b, c};
        float px[3], py[3], w[3];
        for (int i = 0; i < 3; i++) { w[i] = 1 / corners[i].place.w; px[i] = (corners[i].place.x * w[i] * .5f + .5f) * width; py[i] = (.5f - corners[i].place.y * w[i] * .5f) * height; }
        float area = (px[1] - px[0]) * (py[2] - py[0]) - (px[2] - px[0]) * (py[1] - py[0]);
        if (!(std::fabs(area) > 1e-9)) return;
        int x0 = std::max(0.f, std::floor(std::min({px[0], px[1], px[2]}))), x1 = std::min(width - 1.f, std::ceil(std::max({px[0], px[1], px[2]})));
        int y0 = std::max(0.f, std::floor(std::min({py[0], py[1], py[2]}))), y1 = std::min(height - 1.f, std::ceil(std::max({py[0], py[1], py[2]})));
        for (int y = y0; y <= y1; y++) for (int x = x0; x <= x1; x++) {
            float X = x + .5f, Y = y + .5f, s[3];
            s[0] = ((px[1] - X) * (py[2] - Y) - (px[2] - X) * (py[1] - Y)) / area; s[1] = ((px[2] - X) * (py[0] - Y) - (px[0] - X) * (py[2] - Y)) / area; s[2] = 1 - s[0] - s[1];
            if (s[0] < 0 || s[1] < 0 || s[2] <= 0) continue;
            float d = s[0] * w[0] + s[1] * w[1] + s[2] * w[2], k[3] = {s[0] * w[0] / d, s[1] * w[1] / d, s[2] * w[2] / d};
            blend(x, y, mixed(corners, k, float4{X, Y, 0, 1}));
        }
    };
    const auto &corners = given.numbers.at("corners"), &dots = given.numbers.at("dots"), &runs = given.numbers.at("runs");
    for (size_t r = 0; r + 2 < runs.size(); r += 3) {
        TrailNumbers own = given.as<TrailNumbers>("trail");
        own.uTrail.y = runs[r + 2];
        auto corner = [&](int i) { return trail_vertex(uint(i), own, (const TrailCorner *)corners.data()); };
        for (int i = int(runs[r]); i + 2 < int(runs[r] + runs[r + 1]); i++)
            triangle(corner(i), corner(i + 1), corner(i + 2), [&](TrailSeen *c, float *k, float4 place) {
                TrailSeen in; in.place = place;
                in.vLie = c[0].vLie * k[0] + c[1].vLie * k[1] + c[2].vLie * k[2]; in.vAir = c[0].vAir * k[0] + c[1].vAir * k[1] + c[2].vAir * k[2]; in.vLit = c[0].vLit * k[0] + c[1].vLit * k[1] + c[2].vLit * k[2];
                return trail_fragment(in, own, noise, seen);
            });
    }
    for (size_t i = 0; i + 2 < dots.size() / 8; i += 3) {
        const auto &own = given.as<DotNumbers>("dot");
        auto corner = [&](size_t n) { return dot_vertex(uint(n), own, (const DotCorner *)dots.data()); };
        triangle(corner(i), corner(i + 1), corner(i + 2), [&](DotSeen *c, float *k, float4 place) {
            DotSeen in; in.place = place;
            in.vCorner = c[0].vCorner * k[0] + c[1].vCorner * k[1] + c[2].vCorner * k[2]; in.vInk = c[0].vInk * k[0] + c[1].vInk * k[1] + c[2].vInk * k[2];
            return dot_fragment(in, own, seen);
        });
    }
    FILE *file = fopen(argv[2], "wb");
    fprintf(file, "P6\n%d %d\n255\n", width, height);
    for (auto &c : out) { uint8_t rgb[3] = {byte(c.x), byte(c.y), byte(c.z)}; fwrite(rgb, 1, 3, file); }
    fclose(file);
}
