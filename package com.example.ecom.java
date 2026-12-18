package com.example.ecom.services;

import com.example.ecom.dtos.CreateOrUpdateRequestDto;
import com.example.ecom.dtos.CreateOrUpdateResponseDto;
import com.example.ecom.dtos.DeleteInventoryRequestDto;
import com.example.ecom.dtos.ResponseStatus;
import com.example.ecom.exceptions.ProductNotFoundException;
import com.example.ecom.exceptions.UnauthorizedAccessException;
import com.example.ecom.models.Inventory;
import com.example.ecom.models.Product;
import com.example.ecom.models.User;
import com.example.ecom.models.UserType;
import com.example.ecom.repositories.InventoryRepository;
import com.example.ecom.repositories.ProductRepository;
import com.example.ecom.repositories.UserRepository;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.util.Optional;

@Service
public class InventoryServiceImpl implements InventoryService {

    private final InventoryRepository inventoryRepository;
    private final ProductRepository productRepository;
    private final UserRepository userRepository;

    @Autowired
    public InventoryServiceImpl(InventoryRepository inventoryRepository, 
                                ProductRepository productRepository, 
                                UserRepository userRepository) {
        this.inventoryRepository = inventoryRepository;
        this.productRepository = productRepository;
        this.userRepository = userRepository;
    }

    @Override
    public CreateOrUpdateResponseDto createOrUpdateInventory(CreateOrUpdateRequestDto requestDto) {
        User user = userRepository.findById(requestDto.getUserId())
                .orElseThrow(() -> new UnauthorizedAccessException("User not found"));
        
        if (user.getUserType() != UserType.ADMIN) {
            throw new UnauthorizedAccessException("Only admin users can manage inventory");
        }

        Product product = productRepository.findById(requestDto.getProductId())
                .orElseThrow(() -> new ProductNotFoundException("Product not found"));

        Optional<Inventory> existingInventory = inventoryRepository.findByProduct(product);
        Inventory inventory;
        if (existingInventory.isPresent()) {
            inventory = existingInventory.get();
            inventory.setQuantity(requestDto.getQuantity());
        } else {
            inventory = new Inventory();
            inventory.setProduct(product);
            inventory.setQuantity(requestDto.getQuantity());
        }

        Inventory savedInventory = inventoryRepository.save(inventory);

        CreateOrUpdateResponseDto response = new CreateOrUpdateResponseDto();
        response.setInventory(savedInventory);
        response.setStatus(ResponseStatus.SUCCESS);
        return response;
    }

    @Override
    public CreateOrUpdateResponseDto deleteInventory(DeleteInventoryRequestDto requestDto) {
        User user = userRepository.findById(requestDto.getUserId())
                .orElseThrow(() -> new UnauthorizedAccessException("User not found"));

        if (user.getUserType() != UserType.ADMIN) {
            throw new UnauthorizedAccessException("Only admin users can manage inventory");
        }

        Product product = productRepository.findById(requestDto.getProductId())
                .orElseThrow(() -> new ProductNotFoundException("Product not found"));

        Inventory inventory = inventoryRepository.findByProduct(product)
                .orElseThrow(() -> new ProductNotFoundException("Inventory not found for product"));

        inventoryRepository.delete(inventory);

        CreateOrUpdateResponseDto response = new CreateOrUpdateResponseDto();
        response.setStatus(ResponseStatus.SUCCESS);
        return response;
    }
}
