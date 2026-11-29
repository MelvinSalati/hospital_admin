<?php

use App\Http\Controllers\Admin\AdminController;
use App\Http\Controllers\Services\ServiceController;
use Illuminate\Support\Facades\Route;

Route::prefix('v1/admin')->group(function () {
    Route::put('users/{userId}/permissions', [AdminController::class, 'updatePermission']);
    Route::post('users/{userId}/revoke-permissions', [AdminController::class, 'revokePermissions']);
    Route::get('/all-users', [AdminController::class, 'getSystemUsers']);
    Route::get("/purchase-orders", [AdminController::class, 'getPurchaseRequisitions']);
    Route::post("/purchase-requisition/{requisitionId}/approve", [AdminController::class, 'approveRequisition']);
    Route::post('/purchase-requisition/{requisitionId}/rejected', [AdminController::class, 'rejectRequisition']);
    Route::get('/system-users', [AdminController::class, 'getSystemUsers']);
    Route::get('/budgets', [AdminController::class, 'getBudgets']);
    Route::get('/purchase-orders', [AdminController::class, 'getPurchaseRequisitions']);
    Route::get('/purchase-orders/approved', [AdminController::class, 'getPurchaseOrders']);
    Route::post('/users/{userId}/service', [ServiceController::class, 'create']);
    Route::get('/all-budgets', [AdminController::class, 'getBudgets']);
    // New budget and requisition routes 
    Route::get('/departments/collections/{departmentId}', [AdminController::class, 'getDepartmentCollections']);
    Route::get('/purchase-requisition/{id}/check-budget', [AdminController::class, 'checkBudget']);
    Route::post('/purchase-requisition/{id}/approve', [AdminController::class, 'approveRequisition']);
    Route::post('/purchase-requisition/{id}/reject', [AdminController::class, 'rejectRequisition']);
    Route::post('/purchase-order/{id}/release-funds', [AdminController::class, 'releaseFunds']);
    Route::post('reports/generate',[AdminController::class, 'generateCollectionsReport']);
});
