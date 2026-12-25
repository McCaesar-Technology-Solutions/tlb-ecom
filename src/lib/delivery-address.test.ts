import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  canCustomerEditDeliveryAddress,
  normalizeDeliveryAddress,
  orderHasCompleteDeliveryAddress,
} from "./delivery-address.ts";

const valid = {
  recipientName: "Ama Mensah",
  phone: "024 000 0000",
  address: "12 Ring Road East",
  city: "Accra",
  region: "Greater Accra",
  instructions: "Call on arrival",
};

describe("delivery address validation", () => {
  test("accepts a complete Ghana delivery address", () => {
    const result = normalizeDeliveryAddress(valid);
    assert.equal("error" in result, false);
    if ("error" in result) return;
    assert.equal(result.recipientName, "Ama Mensah");
    assert.equal(result.instructions, "Call on arrival");
  });

  test("rejects missing recipient, short address, and invalid phone", () => {
    assert.equal("error" in normalizeDeliveryAddress({ ...valid, recipientName: "  " }), true);
    assert.equal("error" in normalizeDeliveryAddress({ ...valid, address: "Rd" }), true);
    assert.equal("error" in normalizeDeliveryAddress({ ...valid, phone: "12" }), true);
    assert.equal("error" in normalizeDeliveryAddress({ ...valid, city: "" }), true);
    assert.equal("error" in normalizeDeliveryAddress({ ...valid, region: "" }), true);
  });

  test("treats blank instructions as omitted", () => {
    const result = normalizeDeliveryAddress({ ...valid, instructions: "   " });
    assert.equal("error" in result, false);
    if ("error" in result) return;
    assert.equal(result.instructions, null);
  });
});

describe("delivery address completeness and edit window", () => {
  test("requires name, phone, street, city, and region", () => {
    assert.equal(
      orderHasCompleteDeliveryAddress({
        shipping_name: "Ama Mensah",
        shipping_phone: "0240000000",
        shipping_address: "12 Ring Road East",
        shipping_city: "Accra",
        shipping_region: "Greater Accra",
      }),
      true,
    );
    assert.equal(
      orderHasCompleteDeliveryAddress({
        shipping_name: "Ama Mensah",
        shipping_phone: "0240000000",
        shipping_address: null,
        shipping_city: "Accra",
        shipping_region: "Greater Accra",
      }),
      false,
    );
  });

  test("customers may edit the address only while pending or confirmed", () => {
    assert.equal(canCustomerEditDeliveryAddress("pending"), true);
    assert.equal(canCustomerEditDeliveryAddress("paid"), true);
    assert.equal(canCustomerEditDeliveryAddress("processing"), false);
    assert.equal(canCustomerEditDeliveryAddress("shipped"), false);
    assert.equal(canCustomerEditDeliveryAddress("completed"), false);
    assert.equal(canCustomerEditDeliveryAddress("cancelled"), false);
  });
});
