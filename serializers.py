"""Row -> JSON serializers shared by REST routes and socket handlers."""


def message(row):
    if row is None:
        return None
    return {
        "id": row["id"],
        "senderId": row["sender_id"],
        "receiverId": row["receiver_id"],
        "ciphertext": row["ciphertext"],
        "iv": row["iv"],
        "msgType": row["msg_type"],
        "clientMsgId": row["client_msg_id"],
        "delivered": bool(row["delivered"]),
        "read": bool(row["read"]),
        "createdAt": row["created_at"],
    }


def group_message(row):
    if row is None:
        return None
    return {
        "id": row["id"],
        "groupId": row["group_id"],
        "senderId": row["sender_id"],
        "ciphertext": row["ciphertext"],
        "iv": row["iv"],
        "msgType": row["msg_type"],
        "clientMsgId": row["client_msg_id"],
        "createdAt": row["created_at"],
    }


def group(row, members=None):
    return {
        "id": row["id"],
        "name": row["name"],
        "createdBy": row["created_by"],
        "createdAt": row["created_at"],
        "members": members or [],
    }
