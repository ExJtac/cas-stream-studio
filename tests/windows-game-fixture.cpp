#include <windows.h>
#include <d3d11.h>
#include <wrl/client.h>

using Microsoft::WRL::ComPtr;

LRESULT CALLBACK window_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam)
{
    if (message == WM_DESTROY) {
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(window, message, wparam, lparam);
}

int main()
{
    auto instance = GetModuleHandleW(nullptr);
    WNDCLASSW window_class{};
    window_class.hInstance = instance;
    window_class.lpfnWndProc = window_proc;
    window_class.lpszClassName = L"SignalFoundryD3D11Fixture";
    if (!RegisterClassW(&window_class)) return 1;

    auto window = CreateWindowExW(0, window_class.lpszClassName, L"Signal Foundry Direct3D Fixture",
        WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT, 640, 360, nullptr, nullptr, instance, nullptr);
    if (!window) return 2;
    ShowWindow(window, SW_SHOW);

    DXGI_SWAP_CHAIN_DESC format{};
    format.BufferDesc.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
    format.SampleDesc.Count = 1;
    format.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
    format.BufferCount = 2;
    format.OutputWindow = window;
    format.Windowed = TRUE;
    format.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;

    ComPtr<IDXGISwapChain> swap_chain;
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;
    auto initialize = [&](D3D_DRIVER_TYPE driver) {
        return D3D11CreateDeviceAndSwapChain(nullptr, driver, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION,
            &format, swap_chain.ReleaseAndGetAddressOf(), device.ReleaseAndGetAddressOf(), nullptr,
            context.ReleaseAndGetAddressOf());
    };
    if (FAILED(initialize(D3D_DRIVER_TYPE_HARDWARE)) && FAILED(initialize(D3D_DRIVER_TYPE_WARP))) return 3;

    ComPtr<ID3D11Texture2D> buffer;
    if (FAILED(swap_chain->GetBuffer(0, IID_PPV_ARGS(&buffer)))) return 4;
    ComPtr<ID3D11RenderTargetView> render_target;
    if (FAILED(device->CreateRenderTargetView(buffer.Get(), nullptr, &render_target))) return 5;

    constexpr float red[] = {0.92f, 0.02f, 0.06f, 1.0f};
    for (;;) {
        MSG message{};
        while (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE)) {
            if (message.message == WM_QUIT) return 0;
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        context->ClearRenderTargetView(render_target.Get(), red);
        if (FAILED(swap_chain->Present(1, 0))) return 6;
        Sleep(10);
    }
}
